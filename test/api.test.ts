import assert from "node:assert/strict";
import { test } from "node:test";
import type { CheckRunner } from "../src/check/runner.ts";
import { WatchEvents } from "../src/events.ts";
import type { AlertOutbox } from "../src/notify/outbox.ts";
import type { WatchScheduler } from "../src/scheduler.ts";
import { createAppServer } from "../src/server.ts";
import { WatchStore } from "../src/store.ts";
import { DEFAULT_TRIGGER, type WatchState } from "../src/types.ts";

const state: WatchState = {
  available: true,
  price: 12,
  originalPrice: 20,
  currency: "NZD",
  status: "in_stock",
  title: "Thing",
  note: null,
  confidence: 0.9,
  variants: [],
};

function testResult() {
  return {
    state,
    confidence: 0.9,
    usage: { inputTokens: 10, outputTokens: 5, costUsd: 0 },
    contentHash: "hash",
    evidence: { title: "Thing", jsonLdChars: 0, textChars: 5 },
    durationMs: 1,
    model: "m",
  };
}

function fakeRunner(store: WatchStore): CheckRunner {
  return {
    async test() {
      return testResult();
    },
    async testWatch() {
      return testResult();
    },
    async run(id: string) {
      return {
        watch: store.getWatch(id)!,
        check: null,
        alert: null,
        state,
        known: true,
        skipped: false,
        error: null,
      };
    },
  } as unknown as CheckRunner;
}

const scheduler = {
  tick() {},
  start() {},
  stop() {},
  async waitForIdle() {},
} as unknown as WatchScheduler;

const outbox = {
  async deliver() {},
  async flush() {},
  start() {},
  stop() {},
} as unknown as AlertOutbox;

async function withServer(
  run: (base: string, store: WatchStore) => Promise<void>,
): Promise<void> {
  const store = WatchStore.open(":memory:");
  const server = createAppServer({
    store,
    runner: fakeRunner(store),
    scheduler,
    outbox,
    events: new WatchEvents(),
    token: "secret",
    validateUrl: async () => {},
    now: () => new Date("2026-12-04T12:00:00.000Z"),
  });
  const port = await server.listen(0);
  try {
    await run(`http://127.0.0.1:${port}`, store);
  } finally {
    await server.close();
    store.close();
  }
}

function api(
  base: string,
  path: string,
  init: RequestInit = {},
  auth = true,
): Promise<Response> {
  return fetch(`${base}${path}`, {
    ...init,
    headers: {
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(auth ? { authorization: "Bearer secret" } : {}),
      ...(init.headers as Record<string, string> | undefined),
    },
  });
}

test("health is public and watches require auth", async () => {
  await withServer(async (base) => {
    const health = await api(base, "/health", {}, false);
    assert.equal(health.status, 200);

    const denied = await api(base, "/watches", {}, false);
    assert.equal(denied.status, 401);
  });
});

test("watch CRUD, test, check, pause/resume, history, delete", async () => {
  await withServer(async (base) => {
    const created = await api(base, "/watches", {
      method: "POST",
      body: JSON.stringify({
        name: "IKEA",
        url: "https://example.com/grillplats",
        instruction: "Is it in stock?",
        trigger: DEFAULT_TRIGGER,
      }),
    });
    assert.equal(created.status, 201);
    const createdBody = (await created.json()) as { watch: { id: string } };
    const id = createdBody.watch.id;

    const list = await api(base, "/watches");
    assert.equal(list.status, 200);
    const listBody = (await list.json()) as { watches: unknown[] };
    assert.equal(listBody.watches.length, 1);

    const get = await api(base, `/watches/${id}`);
    assert.equal(get.status, 200);

    const patched = await api(base, `/watches/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ name: "Grillplats", intervalMinutes: 60 }),
    });
    assert.equal(patched.status, 200);
    const patchedBody = (await patched.json()) as {
      watch: { name: string; intervalMinutes: number };
    };
    assert.equal(patchedBody.watch.name, "Grillplats");
    assert.equal(patchedBody.watch.intervalMinutes, 60);

    const tested = await api(base, "/watches/test", {
      method: "POST",
      body: JSON.stringify({
        url: "https://example.com/grillplats",
        instruction: "Is it in stock?",
      }),
    });
    assert.equal(tested.status, 200);

    const check = await api(base, `/watches/${id}/check`, { method: "POST" });
    assert.equal(check.status, 200);

    const paused = await api(base, `/watches/${id}/pause`, { method: "POST" });
    const pausedBody = (await paused.json()) as {
      watch: { paused: boolean };
    };
    assert.equal(pausedBody.watch.paused, true);

    const resumed = await api(base, `/watches/${id}/resume`, {
      method: "POST",
    });
    const resumedBody = (await resumed.json()) as {
      watch: { paused: boolean };
    };
    assert.equal(resumedBody.watch.paused, false);

    const history = await api(base, `/watches/${id}/history`);
    assert.equal(history.status, 200);
    const historyBody = (await history.json()) as {
      checks: unknown[];
      alerts: unknown[];
      specs: unknown[];
    };
    assert.deepEqual(historyBody.checks, []);
    assert.deepEqual(historyBody.alerts, []);
    assert.ok(historyBody.specs.length >= 1);

    const deleted = await api(base, `/watches/${id}`, { method: "DELETE" });
    assert.equal(deleted.status, 204);

    const gone = await api(base, `/watches/${id}`);
    assert.equal(gone.status, 404);
  });
});

test("validation errors are 400", async () => {
  await withServer(async (base) => {
    const missing = await api(base, "/watches", {
      method: "POST",
      body: JSON.stringify({ url: "https://example.com" }),
    });
    assert.equal(missing.status, 400);

    const badTrigger = await api(base, "/watches", {
      method: "POST",
      body: JSON.stringify({
        name: "x",
        url: "https://example.com",
        instruction: "x",
        trigger: { mode: "edge", all: [{ field: "a", op: "nope" }] },
      }),
    });
    assert.equal(badTrigger.status, 400);

    const badTest = await api(base, "/watches/test", {
      method: "POST",
      body: JSON.stringify({ url: "https://example.com" }),
    });
    assert.equal(badTest.status, 400);
  });
});
