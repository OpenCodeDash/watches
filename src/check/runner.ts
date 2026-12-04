import type { BrowserProvider } from "../browser/session.ts";
import type { WatchEvent } from "../events.ts";
import type { AlertOutbox } from "../notify/outbox.ts";
import type { WatchStore } from "../store.ts";
import {
  DEFAULT_INPUTS,
  type Alert,
  type CheckInputs,
  type CheckRecord,
  type ExtractResult,
  type ExtractUsage,
  type Watch,
  type WatchPatch,
  type WatchState,
} from "../types.ts";
import { type PageStateExtractor } from "./extract.ts";
import {
  evaluateTrigger,
  shouldNotifyUnknown,
} from "./trigger.ts";

export type CheckMode = "scheduled" | "manual" | "test";

export interface CheckOutcome {
  watch: Watch;
  check: CheckRecord | null;
  alert: Alert | null;
  state: WatchState | null;
  known: boolean;
  skipped: boolean;
  error: string | null;
}

export interface TestOutcome {
  state: WatchState;
  confidence: number;
  usage: ExtractUsage;
  contentHash: string;
  evidence: {
    title: string;
    jsonLdChars: number;
    textChars: number;
  };
  durationMs: number;
  model: string;
}

export interface RunnerDeps {
  store: WatchStore;
  browser: BrowserProvider;
  extractor: PageStateExtractor;
  outbox: AlertOutbox;
  defaultModel: string;
  now?: () => Date;
  random?: () => number;
  onEvent?: (watchId: string, event: WatchEvent) => void;
}

export class BudgetError extends Error {
  constructor(
    message: string,
    readonly nextCheckAt?: string,
  ) {
    super(message);
    this.name = "BudgetError";
  }
}

function startOfUtcDay(date: Date): string {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  ).toISOString();
}

function startOfNextUtcDay(date: Date): string {
  return new Date(
    Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth(),
      date.getUTCDate() + 1,
    ),
  ).toISOString();
}

export function nextCheckAt(
  now: Date,
  intervalMinutes: number,
  jitterPct: number,
  random: () => number = Math.random,
): string {
  const baseMs = Math.max(1, intervalMinutes) * 60_000;
  const jitter = (random() * 2 - 1) * (Math.min(100, jitterPct) / 100);
  return new Date(now.getTime() + baseMs * (1 + jitter)).toISOString();
}

export function backoffCheckAt(
  now: Date,
  intervalMinutes: number,
  failures: number,
): string {
  const baseMs = Math.max(1, intervalMinutes) * 60_000;
  const delay = Math.min(
    baseMs * 2 ** Math.max(0, failures - 1),
    6 * 3_600_000,
  );
  return new Date(now.getTime() + delay).toISOString();
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class CheckRunner {
  constructor(private readonly deps: RunnerDeps) {}

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private random(): number {
    return this.deps.random?.() ?? Math.random();
  }

  private emit(watchId: string, event: WatchEvent): void {
    this.deps.onEvent?.(watchId, event);
  }

  async test(input: {
    url: string;
    instruction: string;
    schema?: Record<string, unknown>;
    model?: string;
    inputs?: Partial<CheckInputs>;
  }): Promise<TestOutcome> {
    const started = Date.now();
    const model = input.model ?? this.deps.defaultModel;
    const evidence = await this.deps.browser.read(input.url, {
      ...DEFAULT_INPUTS,
      ...input.inputs,
    });
    const result = await this.deps.extractor.extract({
      instruction: input.instruction,
      evidence,
      schema: input.schema,
      model,
    });
    return {
      state: result.state,
      confidence: result.state.confidence,
      usage: result.usage,
      contentHash: evidence.contentHash,
      evidence: {
        title: evidence.title,
        jsonLdChars: evidence.jsonLd.length,
        textChars: evidence.text.length,
      },
      durationMs: Date.now() - started,
      model,
    };
  }

  async testWatch(id: string): Promise<TestOutcome> {
    const watch = this.deps.store.getWatch(id);
    if (!watch) throw new Error(`watch ${id} not found`);
    return this.test({
      url: watch.url,
      instruction: watch.instruction,
      schema: watch.stateSchema,
      model: watch.model ?? undefined,
      inputs: watch.inputs,
    });
  }

  async run(id: string, mode: CheckMode = "scheduled"): Promise<CheckOutcome> {
    const store = this.deps.store;
    const watch = store.getWatch(id);
    if (!watch) throw new Error(`watch ${id} not found`);

    const now = this.now();
    if (mode === "scheduled") {
      const dayStart = startOfUtcDay(now);
      const checks = store.countChecksSince(id, dayStart);
      if (checks >= watch.budget.maxChecksPerDay) {
        throw new BudgetError(
          `daily check cap reached (${checks}/${watch.budget.maxChecksPerDay})`,
          startOfNextUtcDay(now),
        );
      }
      if (
        watch.budget.maxCostUsd !== undefined &&
        store.sumCostSince(id, dayStart) >= watch.budget.maxCostUsd
      ) {
        throw new BudgetError(
          `daily cost cap reached ($${watch.budget.maxCostUsd})`,
          startOfNextUtcDay(now),
        );
      }
    }

    const started = Date.now();
    const at = now.toISOString();
    const model = watch.model ?? this.deps.defaultModel;

    let evidence;
    try {
      evidence = await this.deps.browser.read(watch.url, watch.inputs);
    } catch (error) {
      return this.recordFailure(watch, mode, at, started, model, error);
    }

    const unchanged =
      watch.lastContentHash !== null &&
      watch.lastContentHash === evidence.contentHash &&
      watch.lastState !== null;

    let state: WatchState | null;
    let usage: ExtractUsage | null = null;
    let skipped = false;

    if (unchanged && watch.lastState) {
      state = watch.lastState;
      skipped = true;
    } else {
      let result: ExtractResult;
      try {
        result = await this.deps.extractor.extract({
          instruction: watch.instruction,
          evidence,
          schema: watch.stateSchema,
          model,
          maxInputTokens: watch.budget.maxInputTokens,
        });
      } catch (error) {
        return this.recordFailure(watch, mode, at, started, model, error);
      }
      state = result.state;
      usage = result.usage;
    }

    const known = skipped
      ? true
      : this.deps.extractor.isConfident(state);

    if (!known) {
      return this.recordUnknown(
        watch,
        mode,
        at,
        started,
        model,
        evidence.contentHash,
        state,
        usage,
      );
    }

    const previous = watch.lastState;
    const baseline = watch.baselineState ?? state;
    const evaluation = evaluateTrigger({
      spec: watch.trigger,
      current: state,
      previous,
      baseline,
      armed: watch.triggerArmed,
      lastNotifiedAt: watch.lastNotifiedAt,
      now,
    });

    const check = store.recordCheck({
      watchId: watch.id,
      at,
      ok: true,
      skipped,
      state,
      confidence: state.confidence,
      contentHash: evidence.contentHash,
      model: skipped ? null : model,
      inputTokens: usage?.inputTokens ?? null,
      outputTokens: usage?.outputTokens ?? null,
      costUsd: usage?.costUsd ?? null,
      durationMs: Date.now() - started,
    });

    const patch: WatchPatch = {
      lastCheckAt: at,
      lastState: state,
      baselineState: baseline,
      lastContentHash: evidence.contentHash,
      lastSuccessAt: at,
      consecutiveUnknowns: 0,
      consecutiveFailures: 0,
      triggerArmed: evaluation.armed,
      nextCheckAt: nextCheckAt(
        now,
        watch.intervalMinutes,
        watch.jitterPct,
        () => this.random(),
      ),
    };
    let updated = store.updateWatch(watch.id, patch, at);
    this.emit(watch.id, {
      type: "check",
      at,
      checkId: check.id,
      known: true,
      skipped,
      state,
      error: null,
    });

    let alert: Alert | null = null;
    if (evaluation.fire) {
      alert = store.addAlert(
        {
          watchId: watch.id,
          checkId: check.id,
          kind: "trigger",
          reason: evaluation.reason,
          state,
        },
        at,
      );
      updated = store.updateWatch(
        watch.id,
        { lastNotifiedAt: at },
        at,
      );
      await this.deps.outbox.deliver(alert.id);
      this.emit(watch.id, {
        type: "alert",
        at,
        alertId: alert.id,
        kind: alert.kind,
        reason: alert.reason,
      });
    }

    return {
      watch: updated,
      check,
      alert,
      state,
      known: true,
      skipped,
      error: null,
    };
  }

  private async recordUnknown(
    watch: Watch,
    mode: CheckMode,
    at: string,
    started: number,
    model: string,
    contentHash: string,
    state: WatchState,
    usage: ExtractUsage | null,
  ): Promise<CheckOutcome> {
    const store = this.deps.store;
    const now = this.now();
    const unknowns = watch.consecutiveUnknowns + 1;

    const check = store.recordCheck({
      watchId: watch.id,
      at,
      ok: true,
      skipped: false,
      state,
      confidence: state.confidence,
      contentHash,
      model,
      inputTokens: usage?.inputTokens ?? null,
      outputTokens: usage?.outputTokens ?? null,
      costUsd: usage?.costUsd ?? null,
      error: "low confidence",
      durationMs: Date.now() - started,
    });

    let updated = store.updateWatch(
      watch.id,
      {
        lastCheckAt: at,
        consecutiveUnknowns: unknowns,
        consecutiveFailures: 0,
        nextCheckAt: nextCheckAt(
          now,
          watch.intervalMinutes,
          watch.jitterPct,
          () => this.random(),
        ),
      },
      at,
    );
    this.emit(watch.id, {
      type: "check",
      at,
      checkId: check.id,
      known: false,
      skipped: false,
      state,
      error: "low confidence",
    });

    let alert: Alert | null = null;
    if (
      shouldNotifyUnknown({
        consecutiveUnknowns: unknowns,
        policy: watch.unknown,
        lastUnknownNotifiedAt: watch.lastUnknownNotifiedAt,
        now,
      })
    ) {
      alert = store.addAlert(
        {
          watchId: watch.id,
          checkId: check.id,
          kind: "unknown",
          reason: {
            consecutiveUnknowns: unknowns,
            confidence: state.confidence,
          },
          state,
        },
        at,
      );
      updated = store.updateWatch(
        watch.id,
        { lastUnknownNotifiedAt: at },
        at,
      );
      await this.deps.outbox.deliver(alert.id);
      this.emit(watch.id, {
        type: "alert",
        at,
        alertId: alert.id,
        kind: alert.kind,
        reason: alert.reason,
      });
    }

    return {
      watch: updated,
      check,
      alert,
      state,
      known: false,
      skipped: false,
      error: null,
    };
  }

  private async recordFailure(
    watch: Watch,
    mode: CheckMode,
    at: string,
    started: number,
    model: string,
    error: unknown,
  ): Promise<CheckOutcome> {
    const store = this.deps.store;
    const now = this.now();
    const failures = watch.consecutiveFailures + 1;

    const check = store.recordCheck({
      watchId: watch.id,
      at,
      ok: false,
      skipped: false,
      state: null,
      confidence: null,
      contentHash: null,
      model,
      error: errorText(error),
      durationMs: Date.now() - started,
    });

    const updated = store.updateWatch(
      watch.id,
      {
        lastCheckAt: at,
        consecutiveFailures: failures,
        nextCheckAt: backoffCheckAt(
          now,
          watch.intervalMinutes,
          failures,
        ),
      },
      at,
    );
    this.emit(watch.id, {
      type: "check",
      at,
      checkId: check.id,
      known: false,
      skipped: false,
      state: null,
      error: errorText(error),
    });

    let alert: Alert | null = null;
    if (failures === 5) {
      alert = store.addAlert(
        {
          watchId: watch.id,
          checkId: check.id,
          kind: "degraded",
          reason: `failed ${failures} times: ${errorText(error)}`,
          state: null,
        },
        at,
      );
      await this.deps.outbox.deliver(alert.id);
      this.emit(watch.id, {
        type: "alert",
        at,
        alertId: alert.id,
        kind: alert.kind,
        reason: alert.reason,
      });
    }

    return {
      watch: updated,
      check,
      alert,
      state: null,
      known: false,
      skipped: false,
      error: errorText(error),
    };
  }
}
