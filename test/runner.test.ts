import assert from "node:assert/strict";
import { test } from "node:test";
import { buildEvidence } from "../src/check/evidence.ts";
import { PageStateExtractor } from "../src/check/extract.ts";
import { BudgetError, CheckRunner } from "../src/check/runner.ts";
import type { BrowserProvider } from "../src/browser/session.ts";
import type {
  StructuredRequest,
  StructuredResult,
} from "../src/model/responses.ts";
import { AlertOutbox } from "../src/notify/outbox.ts";
import type { Notification, Notifier } from "../src/notify/gotify.ts";
import { WatchStore } from "../src/store.ts";
import type { PageEvidence, TriggerSpec } from "../src/types.ts";

class FakeBrowser implements BrowserProvider {
  private index = 0;

  constructor(private readonly pages: PageEvidence[]) {}

  async read(): Promise<PageEvidence> {
    const page = this.pages[Math.min(this.index, this.pages.length - 1)];
    this.index += 1;
    if (!page) throw new Error("no page");
    return page;
  }

  async close(): Promise<void> {}
}

class ThrowingBrowser implements BrowserProvider {
  async read(): Promise<PageEvidence> {
    throw new Error("render failed");
  }
  async close(): Promise<void> {}
}

class FakeClient {
  readonly requests: StructuredRequest[] = [];
  private index = 0;

  constructor(private readonly responses: Array<StructuredResult<unknown> | Error>) {}

  async structured<T>(request: StructuredRequest): Promise<StructuredResult<T>> {
    this.requests.push(request);
    const next = this.responses[Math.min(this.index, this.responses.length - 1)];
    this.index += 1;
    if (next instanceof Error) throw next;
    return next as StructuredResult<T>;
  }
}

class FakeNotifier implements Notifier {
  readonly sent: Notification[] = [];
  async send(notification: Notification): Promise<void> {
    this.sent.push(notification);
  }
}

function page(text: string): PageEvidence {
  return buildEvidence({
    url: "https://example.com",
    title: "Thing",
    jsonLd: "",
    text,
    inputs: { jsonld: true, title: true, text: true },
    limits: { maxJsonLdChars: 100, maxTextChars: 100 },
  });
}

function response(available: boolean, confidence = 0.9): StructuredResult<unknown> {
  return {
    data: {
      available,
      confidence,
      price: null,
      originalPrice: null,
      currency: null,
      status: null,
      title: "Thing",
      note: null,
      variants: [],
    },
    usage: { input_tokens: 10, output_tokens: 5 },
  };
}

function trigger(): TriggerSpec {
  return {
    mode: "edge",
    all: [{ field: "available", op: "eq", value: true }],
    cooldownMinutes: 30,
  };
}

function setup(
  browser: BrowserProvider,
  client: FakeClient,
  clock: { value: Date },
) {
  const store = WatchStore.open(":memory:");
  const notifier = new FakeNotifier();
  const outbox = new AlertOutbox(store, notifier, {
    intervalMs: 1_000_000,
    maxAttempts: 5,
    now: () => clock.value,
  });
  const extractor = new PageStateExtractor(client, {
    minConfidence: 0.5,
    inputCostPer1k: 0,
    outputCostPer1k: 0,
  });
  const runner = new CheckRunner({
    store,
    browser,
    extractor,
    outbox,
    defaultModel: "m",
    now: () => clock.value,
    random: () => 0.5,
  });
  return { store, notifier, outbox, runner };
}

test("fires once per real transition and short-circuits unchanged pages", async () => {
  const clock = { value: new Date("2026-12-04T12:00:00.000Z") };
  const client = new FakeClient([
    response(false),
    response(true),
    response(false),
    response(true),
  ]);
  const browser = new FakeBrowser([
    page("out of stock"),
    page("in stock"),
    page("in stock"),
    page("out again"),
    page("in again"),
  ]);
  const { store, notifier, runner } = setup(browser, client, clock);
  const watch = store.createWatch({
    name: "IKEA",
    url: "https://example.com",
    instruction: "Is it in stock?",
    trigger: trigger(),
    intervalMinutes: 30,
    jitterPct: 0,
  });

  const first = await runner.run(watch.id);
  assert.equal(first.alert, null);
  assert.equal(first.watch.lastState?.available, false);

  clock.value = new Date(clock.value.getTime() + 31 * 60_000);
  const second = await runner.run(watch.id);
  assert.equal(second.alert?.kind, "trigger");
  assert.equal(second.watch.lastState?.available, true);
  assert.equal(notifier.sent.length, 1);

  clock.value = new Date(clock.value.getTime() + 31 * 60_000);
  const third = await runner.run(watch.id);
  assert.equal(third.skipped, true);
  assert.equal(third.alert, null);
  assert.equal(client.requests.length, 2, "unchanged page skips the model");

  clock.value = new Date(clock.value.getTime() + 31 * 60_000);
  await runner.run(watch.id);
  clock.value = new Date(clock.value.getTime() + 31 * 60_000);
  const fifth = await runner.run(watch.id);
  assert.equal(fifth.alert?.kind, "trigger");
  assert.equal(notifier.sent.length, 2);

  store.close();
});

test("unknowns notify after N and never fire a trigger", async () => {
  const clock = { value: new Date("2026-12-04T12:00:00.000Z") };
  const client = new FakeClient([
    response(true, 0.2),
    response(true, 0.2),
    response(true, 0.2),
  ]);
  const browser = new FakeBrowser([page("ambiguous")]);
  const { store, notifier, runner } = setup(browser, client, clock);
  const watch = store.createWatch({
    name: "unknown",
    url: "https://example.com",
    instruction: "in stock?",
    trigger: trigger(),
    unknown: { notifyAfter: 3, throttleHours: 24 },
  });

  const first = await runner.run(watch.id);
  assert.equal(first.known, false);
  assert.equal(first.check?.ok, true);
  assert.equal(first.check?.error, "low confidence");
  assert.equal(notifier.sent.length, 0);

  clock.value = new Date(clock.value.getTime() + 1_000);
  await runner.run(watch.id);
  clock.value = new Date(clock.value.getTime() + 1_000);
  const third = await runner.run(watch.id);
  assert.equal(third.alert?.kind, "unknown");
  assert.equal(notifier.sent.length, 1);
  assert.equal(third.watch.lastState, null);

  store.close();
});

test("failures back off and notify once when degraded", async () => {
  const clock = { value: new Date("2026-12-04T12:00:00.000Z") };
  const client = new FakeClient([response(false)]);
  const { store, notifier, runner } = setup(
    new ThrowingBrowser(),
    client,
    clock,
  );
  const watch = store.createWatch({
    name: "broken",
    url: "https://example.com",
    instruction: "in stock?",
    trigger: trigger(),
    intervalMinutes: 30,
  });

  const first = await runner.run(watch.id);
  assert.equal(first.check?.ok, false);
  assert.equal(first.watch.consecutiveFailures, 1);
  assert.ok(
    new Date(first.watch.nextCheckAt ?? 0).getTime() >
      clock.value.getTime(),
  );

  for (let index = 0; index < 4; index += 1) {
    clock.value = new Date(clock.value.getTime() + 1_000);
    await runner.run(watch.id);
  }
  assert.equal(notifier.sent.length, 1);
  assert.match(notifier.sent[0]!.title, /degraded/);
  store.close();
});

test("scheduled checks respect the daily cap", async () => {
  const clock = { value: new Date("2026-12-04T12:00:00.000Z") };
  const client = new FakeClient([response(false)]);
  const { store, runner } = setup(
    new FakeBrowser([page("out")]),
    client,
    clock,
  );
  const watch = store.createWatch({
    name: "capped",
    url: "https://example.com",
    instruction: "in stock?",
    trigger: trigger(),
    budget: { maxChecksPerDay: 1 },
  });
  store.recordCheck({
    watchId: watch.id,
    at: clock.value.toISOString(),
    ok: true,
    durationMs: 1,
  });

  await assert.rejects(() => runner.run(watch.id, "scheduled"), BudgetError);
  const manual = await runner.run(watch.id, "manual");
  assert.equal(manual.check?.ok, true);
  store.close();
});
