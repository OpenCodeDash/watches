import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BudgetError,
  backoffCheckAt,
  nextCheckAt,
  type CheckRunner,
} from "../src/check/runner.ts";
import { WatchScheduler } from "../src/scheduler.ts";
import { WatchStore } from "../src/store.ts";
import { DEFAULT_TRIGGER } from "../src/types.ts";

class FakeRunner {
  readonly calls: string[] = [];

  constructor(
    private readonly delayMs = 0,
    private readonly error?: Error,
  ) {}

  async run(id: string): Promise<unknown> {
    this.calls.push(id);
    if (this.delayMs) {
      await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    }
    if (this.error) throw this.error;
    return {};
  }
}

function watch(store: WatchStore, name: string, nextCheckAt: Date, paused = false) {
  return store.createWatch({
    name,
    url: `https://example.com/${name}`,
    instruction: "x",
    trigger: DEFAULT_TRIGGER,
    nextCheckAt: nextCheckAt.toISOString(),
    paused,
  });
}

test("runs only due, unpaused watches", async () => {
  const store = WatchStore.open(":memory:");
  const now = new Date("2026-12-04T12:00:00.000Z");
  const due = watch(store, "due", new Date(now.getTime() - 60_000));
  watch(store, "later", new Date(now.getTime() + 60_000));
  watch(store, "paused", new Date(now.getTime() - 60_000), true);

  const runner = new FakeRunner();
  const scheduler = new WatchScheduler({
    store,
    runner: runner as unknown as CheckRunner,
    concurrency: 2,
    tickMs: 1_000_000,
    now: () => now,
  });

  scheduler.tick();
  await scheduler.waitForIdle();
  assert.deepEqual(runner.calls, [due.id]);
  scheduler.stop();
  store.close();
});

test("respects the concurrency limit", async () => {
  const store = WatchStore.open(":memory:");
  const now = new Date("2026-12-04T12:00:00.000Z");
  for (const name of ["a", "b", "c"]) {
    watch(store, name, new Date(now.getTime() - 60_000));
  }
  const runner = new FakeRunner(20);
  const scheduler = new WatchScheduler({
    store,
    runner: runner as unknown as CheckRunner,
    concurrency: 1,
    tickMs: 1_000_000,
    now: () => now,
  });

  scheduler.tick();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(runner.calls.length, 1);
  await scheduler.waitForIdle();
  assert.equal(runner.calls.length, 3);
  scheduler.stop();
  store.close();
});

test("budget errors reschedule the watch", async () => {
  const store = WatchStore.open(":memory:");
  const now = new Date("2026-12-04T12:00:00.000Z");
  const due = watch(store, "due", new Date(now.getTime() - 60_000));
  const next = "2026-12-05T00:00:00.000Z";
  const runner = new FakeRunner(0, new BudgetError("cap", next));
  const scheduler = new WatchScheduler({
    store,
    runner: runner as unknown as CheckRunner,
    concurrency: 1,
    tickMs: 1_000_000,
    now: () => now,
  });

  scheduler.tick();
  await scheduler.waitForIdle();
  assert.equal(store.getWatch(due.id)?.nextCheckAt, next);
  scheduler.stop();
  store.close();
});

test("nextCheckAt applies bounded jitter", () => {
  const now = new Date("2026-12-04T12:00:00.000Z");
  const low = new Date(nextCheckAt(now, 30, 10, () => 0));
  const high = new Date(nextCheckAt(now, 30, 10, () => 1));
  assert.equal(low.getTime() - now.getTime(), 27 * 60_000);
  assert.equal(high.getTime() - now.getTime(), 33 * 60_000);
});

test("backoff grows and caps at six hours", () => {
  const now = new Date("2026-12-04T12:00:00.000Z");
  assert.equal(
    new Date(backoffCheckAt(now, 30, 1)).getTime() - now.getTime(),
    30 * 60_000,
  );
  assert.equal(
    new Date(backoffCheckAt(now, 30, 2)).getTime() - now.getTime(),
    60 * 60_000,
  );
  assert.equal(
    new Date(backoffCheckAt(now, 30, 20)).getTime() - now.getTime(),
    6 * 3_600_000,
  );
});
