import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { z } from "zod";
import {
  BudgetError,
  nextCheckAt,
  type CheckRunner,
} from "./check/runner.ts";
import type { WatchEvents } from "./events.ts";
import type { AlertOutbox } from "./notify/outbox.ts";
import type { WatchScheduler } from "./scheduler.ts";
import type { WatchStore } from "./store.ts";
import { DEFAULT_STATE_SCHEMA, type WatchPatch } from "./types.ts";
import { assertSafeHttpUrl } from "./util/net.ts";

export interface ServerDeps {
  store: WatchStore;
  runner: CheckRunner;
  scheduler: WatchScheduler;
  outbox: AlertOutbox;
  events: WatchEvents;
  token?: string;
  now?: () => Date;
  /** Overridable for tests; defaults to the SSRF guard. */
  validateUrl?: (url: string) => Promise<void>;
}

export interface AppServer {
  server: Server;
  listen(port?: number, host?: string): Promise<number>;
  close(): Promise<void>;
}

const MAX_BODY = 1_000_000;

const TriggerConditionSchema = z.object({
  field: z.string().min(1),
  op: z.enum([
    "eq",
    "neq",
    "gt",
    "gte",
    "lt",
    "lte",
    "contains",
    "exists",
    "changed",
    "dropped_pct",
  ]),
  value: z.unknown().optional(),
  vs: z.enum(["previous", "baseline"]).optional(),
});

const TriggerSchema = z.object({
  mode: z.literal("edge").default("edge"),
  all: z.array(TriggerConditionSchema).min(1),
  cooldownMinutes: z.number().int().min(0).max(10_080).optional(),
});

const InputsSchema = z
  .object({
    jsonld: z.boolean().optional(),
    title: z.boolean().optional(),
    text: z.boolean().optional(),
  })
  .optional();

const BudgetSchema = z
  .object({
    maxChecksPerDay: z.number().int().min(1).max(2_000).optional(),
    maxInputTokens: z.number().int().min(100).max(1_000_000).optional(),
    maxCostUsd: z.number().min(0).max(1_000).optional(),
  })
  .optional();

const NotifySchema = z
  .object({ priority: z.number().int().min(0).max(10).optional() })
  .optional();

const UnknownSchema = z
  .object({
    notifyAfter: z.number().int().min(1).max(100).optional(),
    throttleHours: z.number().min(0).max(720).optional(),
  })
  .optional();

const CreateWatchSchema = z.object({
  name: z.string().min(1).max(120),
  url: z.string().min(1).max(2_000),
  instruction: z.string().min(1).max(4_000),
  trigger: TriggerSchema,
  stateSchema: z.record(z.string(), z.unknown()).optional(),
  inputs: InputsSchema,
  model: z.string().min(1).max(120).nullable().optional(),
  budget: BudgetSchema,
  notify: NotifySchema,
  unknown: UnknownSchema,
  intervalMinutes: z.number().int().min(5).max(1_440).optional(),
  jitterPct: z.number().min(0).max(50).optional(),
  paused: z.boolean().optional(),
});

const UpdateWatchSchema = z
  .object({
    name: z.string().min(1).max(120).optional(),
    url: z.string().min(1).max(2_000).optional(),
    instruction: z.string().min(1).max(4_000).optional(),
    trigger: TriggerSchema.optional(),
    stateSchema: z.record(z.string(), z.unknown()).optional(),
    inputs: InputsSchema,
    model: z.string().min(1).max(120).nullable().optional(),
    budget: BudgetSchema,
    notify: NotifySchema,
    unknown: UnknownSchema,
    intervalMinutes: z.number().int().min(5).max(1_440).optional(),
    jitterPct: z.number().min(0).max(50).optional(),
    paused: z.boolean().optional(),
  })
  .strict();

const TestWatchSchema = z.object({
  url: z.string().min(1).max(2_000),
  instruction: z.string().min(1).max(4_000),
  stateSchema: z.record(z.string(), z.unknown()).optional(),
  model: z.string().min(1).max(120).optional(),
  inputs: InputsSchema,
});

function send(res: ServerResponse, status: number, body: unknown): void {
  if (status === 204) {
    res.writeHead(204);
    res.end();
    return;
  }
  const payload =
    typeof body === "string" ? body : JSON.stringify(body, null, 2);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(payload);
}

function authorized(req: IncomingMessage, token?: string): boolean {
  if (!token) return true;
  return req.headers.authorization === `Bearer ${token}`;
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY) throw new Error("body too large");
    chunks.push(buffer);
  }
  if (!chunks.length) return {};
  const raw = Buffer.concat(chunks).toString("utf8");
  return JSON.parse(raw) as unknown;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function zodMessage(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`)
    .join("; ");
}

export function createAppServer(deps: ServerDeps): AppServer {
  const validateUrl =
    deps.validateUrl ??
    (async (url: string) => {
      await assertSafeHttpUrl(url);
    });
  const now = () => (deps.now?.() ?? new Date());

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    const segments = path.split("/").filter(Boolean);

    if (path === "/health") {
      return send(res, 200, { status: "ok", service: "watches" });
    }

    if (!authorized(req, deps.token)) {
      return send(res, 401, { error: "unauthorized" });
    }

    try {
      if (segments[0] !== "watches") {
        return send(res, 404, {
          error: `no route for ${req.method} ${path}`,
        });
      }

      if (segments.length === 1) {
        if (req.method === "GET") {
          return send(res, 200, { watches: deps.store.listWatches() });
        }
        if (req.method === "POST") {
          const body = CreateWatchSchema.parse(await readJson(req));
          await validateUrl(body.url);
          const watch = deps.store.createWatch({
            ...body,
            stateSchema: body.stateSchema ?? DEFAULT_STATE_SCHEMA,
          });
          deps.scheduler.tick();
          return send(res, 201, { watch });
        }
        return send(res, 405, { error: "method not allowed" });
      }

      if (segments[1] === "test" && segments.length === 2) {
        if (req.method !== "POST") {
          return send(res, 405, { error: "method not allowed" });
        }
        const body = TestWatchSchema.parse(await readJson(req));
        await validateUrl(body.url);
        const result = await deps.runner.test({
          url: body.url,
          instruction: body.instruction,
          schema: body.stateSchema,
          model: body.model,
          inputs: body.inputs,
        });
        return send(res, 200, { result });
      }

      const id = segments[1]!;
      const watch = deps.store.getWatch(id);
      if (!watch) return send(res, 404, { error: "watch not found" });
      const action = segments[2];

      if (!action) {
        if (req.method === "GET") {
          return send(res, 200, {
            watch,
            specs: deps.store.listSpecVersions(id),
          });
        }
        if (req.method === "PATCH") {
          const body = UpdateWatchSchema.parse(await readJson(req));
          if (body.url) await validateUrl(body.url);
          const patch: WatchPatch = { ...body };
          if (body.intervalMinutes !== undefined || body.jitterPct !== undefined) {
            patch.nextCheckAt = nextCheckAt(
              now(),
              body.intervalMinutes ?? watch.intervalMinutes,
              body.jitterPct ?? watch.jitterPct,
            );
          }
          if (body.paused === false && watch.paused) {
            patch.nextCheckAt = now().toISOString();
          }
          const updated = deps.store.updateWatch(id, patch);
          deps.scheduler.tick();
          return send(res, 200, { watch: updated });
        }
        if (req.method === "DELETE") {
          deps.store.deleteWatch(id);
          return send(res, 204, null);
        }
        return send(res, 405, { error: "method not allowed" });
      }

      if (action === "history" && req.method === "GET") {
        const limit = Math.min(
          200,
          Math.max(1, Number(url.searchParams.get("limit") ?? 50)),
        );
        return send(res, 200, {
          checks: deps.store.listChecks(id, limit),
          alerts: deps.store.listAlerts(id, limit),
          specs: deps.store.listSpecVersions(id),
        });
      }

      if (action === "test" && req.method === "POST") {
        const result = await deps.runner.testWatch(id);
        return send(res, 200, { result });
      }

      if (action === "check" && req.method === "POST") {
        const outcome = await deps.runner.run(id, "manual");
        return send(res, 200, {
          watch: outcome.watch,
          check: outcome.check,
          alert: outcome.alert,
        });
      }

      if (action === "pause" && req.method === "POST") {
        const updated = deps.store.updateWatch(id, { paused: true });
        return send(res, 200, { watch: updated });
      }

      if (action === "resume" && req.method === "POST") {
        const updated = deps.store.updateWatch(id, {
          paused: false,
          nextCheckAt: now().toISOString(),
        });
        deps.scheduler.tick();
        return send(res, 200, { watch: updated });
      }

      if (action === "events" && req.method === "GET") {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache",
          connection: "keep-alive",
          "x-accel-buffering": "no",
        });
        const write = (payload: unknown) =>
          res.write(`data: ${JSON.stringify(payload)}\n\n`);
        write({ type: "status", watch });
        const off = deps.events.on(id, (event) => write(event));
        const ping = setInterval(() => res.write(": ping\n\n"), 15_000);
        req.on("close", () => {
          clearInterval(ping);
          off();
        });
        return;
      }

      return send(res, 404, {
        error: `no route for ${req.method} ${path}`,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return send(res, 400, { error: zodMessage(error) });
      }
      if (error instanceof BudgetError) {
        return send(res, 429, {
          error: error.message,
          nextCheckAt: error.nextCheckAt ?? null,
        });
      }
      if (error instanceof SyntaxError) {
        return send(res, 400, { error: "invalid JSON body" });
      }
      const message = errorText(error);
      if (
        message.startsWith("blocked") ||
        message.startsWith("invalid URL") ||
        message.startsWith("unsupported protocol") ||
        message.startsWith("host not allowed") ||
        message.startsWith("could not resolve")
      ) {
        return send(res, 400, { error: message });
      }
      return send(res, 500, { error: message });
    }
  });

  return {
    server,
    listen(port = 7333, host = "127.0.0.1") {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => {
          const address = server.address();
          if (!address || typeof address === "string") {
            reject(new Error("server did not bind to a port"));
            return;
          }
          resolve(address.port);
        });
      });
    },
    close() {
      return new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}
