import assert from "node:assert/strict";
import { test } from "node:test";
import {
  evaluateTrigger,
  shouldNotifyUnknown,
} from "../src/check/trigger.ts";
import type { TriggerSpec, WatchState } from "../src/types.ts";

function state(overrides: Partial<WatchState> = {}): WatchState {
  return {
    available: null,
    price: null,
    originalPrice: null,
    currency: "NZD",
    status: null,
    title: "Thing",
    note: null,
    confidence: 0.9,
    variants: [],
    ...overrides,
  };
}

function spec(overrides: Partial<TriggerSpec> = {}): TriggerSpec {
  return {
    mode: "edge",
    all: [{ field: "available", op: "eq", value: true }],
    cooldownMinutes: 30,
    ...overrides,
  };
}

const now = new Date("2026-12-04T12:00:00.000Z");

test("fires on the false -> true edge, then stays disarmed", () => {
  const current = state({ available: true });
  const previous = state({ available: false });
  const first = evaluateTrigger({
    spec: spec(),
    current,
    previous,
    baseline: previous,
    armed: true,
    lastNotifiedAt: null,
    now,
  });
  assert.equal(first.fire, true);
  assert.equal(first.armed, false);

  const second = evaluateTrigger({
    spec: spec(),
    current,
    previous,
    baseline: previous,
    armed: first.armed,
    lastNotifiedAt: now.toISOString(),
    now,
  });
  assert.equal(second.fire, false);
  assert.equal(second.armed, false);
});

test("re-arms when the condition goes false", () => {
  const result = evaluateTrigger({
    spec: spec(),
    current: state({ available: false }),
    previous: state({ available: true }),
    baseline: state({ available: false }),
    armed: false,
    lastNotifiedAt: null,
    now,
  });
  assert.equal(result.fire, false);
  assert.equal(result.armed, true);
});

test("price threshold fires", () => {
  const result = evaluateTrigger({
    spec: spec({ all: [{ field: "price", op: "lte", value: 200 }] }),
    current: state({ price: 199 }),
    previous: state({ price: 250 }),
    baseline: state({ price: 250 }),
    armed: true,
    lastNotifiedAt: null,
    now,
  });
  assert.equal(result.fire, true);
});

test("price drop vs baseline fires at the threshold", () => {
  const result = evaluateTrigger({
    spec: spec({
      all: [{ field: "price", op: "dropped_pct", value: 15, vs: "baseline" }],
    }),
    current: state({ price: 80 }),
    previous: state({ price: 100 }),
    baseline: state({ price: 100 }),
    armed: true,
    lastNotifiedAt: null,
    now,
  });
  assert.equal(result.fire, true);
});

test("price drop below the threshold does not fire", () => {
  const result = evaluateTrigger({
    spec: spec({
      all: [{ field: "price", op: "dropped_pct", value: 15, vs: "baseline" }],
    }),
    current: state({ price: 90 }),
    previous: state({ price: 100 }),
    baseline: state({ price: 100 }),
    armed: true,
    lastNotifiedAt: null,
    now,
  });
  assert.equal(result.fire, false);
});

test("ticket status transition fires", () => {
  const result = evaluateTrigger({
    spec: spec({ all: [{ field: "status", op: "eq", value: "on_sale" }] }),
    current: state({ status: "on_sale" }),
    previous: state({ status: "coming_soon" }),
    baseline: state({ status: "coming_soon" }),
    armed: true,
    lastNotifiedAt: null,
    now,
  });
  assert.equal(result.fire, true);
});

test("changed on a first success does not fire", () => {
  const result = evaluateTrigger({
    spec: spec({ all: [{ field: "available", op: "changed" }] }),
    current: state({ available: true }),
    previous: null,
    baseline: state({ available: true }),
    armed: true,
    lastNotifiedAt: null,
    now,
  });
  assert.equal(result.fire, false);
});

test("cooldown swallows a flap and stays disarmed", () => {
  const result = evaluateTrigger({
    spec: spec({ cooldownMinutes: 30 }),
    current: state({ available: true }),
    previous: state({ available: false }),
    baseline: state({ available: false }),
    armed: true,
    lastNotifiedAt: new Date(now.getTime() - 5 * 60_000).toISOString(),
    now,
  });
  assert.equal(result.fire, false);
  assert.equal(result.armed, false);
});

test("unknown notifications respect the threshold and throttle", () => {
  const policy = { notifyAfter: 3, throttleHours: 24 };
  assert.equal(
    shouldNotifyUnknown({
      consecutiveUnknowns: 2,
      policy,
      lastUnknownNotifiedAt: null,
      now,
    }),
    false,
  );
  assert.equal(
    shouldNotifyUnknown({
      consecutiveUnknowns: 3,
      policy,
      lastUnknownNotifiedAt: null,
      now,
    }),
    true,
  );
  assert.equal(
    shouldNotifyUnknown({
      consecutiveUnknowns: 4,
      policy,
      lastUnknownNotifiedAt: new Date(
        now.getTime() - 3_600_000,
      ).toISOString(),
      now,
    }),
    false,
  );
  assert.equal(
    shouldNotifyUnknown({
      consecutiveUnknowns: 4,
      policy,
      lastUnknownNotifiedAt: new Date(
        now.getTime() - 25 * 3_600_000,
      ).toISOString(),
      now,
    }),
    true,
  );
});
