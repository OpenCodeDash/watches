import assert from "node:assert/strict";
import { test } from "node:test";
import { WatchStore } from "../src/store.ts";
import { DEFAULT_TRIGGER, type WatchState } from "../src/types.ts";

const state: WatchState = {
  available: true,
  price: 10,
  originalPrice: 20,
  currency: "NZD",
  status: "in_stock",
  title: "Thing",
  note: null,
  confidence: 0.9,
  variants: [],
};

function open(): WatchStore {
  return WatchStore.open(":memory:");
}

test("create, get, list, update, delete", () => {
  const store = open();
  const watch = store.createWatch({
    name: "IKEA Grillplats",
    url: "https://example.com/grillplats",
    instruction: "Is it in stock?",
    trigger: DEFAULT_TRIGGER,
  });

  assert.equal(store.getWatch(watch.id)?.name, "IKEA Grillplats");
  assert.equal(store.listWatches().length, 1);
  assert.equal(watch.triggerArmed, true);
  assert.equal(store.listSpecVersions(watch.id).length, 1);

  const updated = store.updateWatch(watch.id, {
    name: "Grillplats",
    inputs: { text: false },
  });
  assert.equal(updated.name, "Grillplats");
  assert.equal(updated.inputs.text, false);
  assert.equal(updated.inputs.jsonld, true);

  store.updateWatch(watch.id, { instruction: "Is it available?" });
  assert.equal(store.listSpecVersions(watch.id).length, 2);

  assert.equal(store.deleteWatch(watch.id), true);
  assert.equal(store.getWatch(watch.id), null);
  store.close();
});

test("dueWatches respects pause and next_check_at", () => {
  const store = open();
  const past = new Date(Date.now() - 60_000).toISOString();
  const future = new Date(Date.now() + 60_000).toISOString();

  const due = store.createWatch({
    name: "due",
    url: "https://example.com/a",
    instruction: "x",
    trigger: DEFAULT_TRIGGER,
    nextCheckAt: past,
  });
  const later = store.createWatch({
    name: "later",
    url: "https://example.com/b",
    instruction: "x",
    trigger: DEFAULT_TRIGGER,
    nextCheckAt: future,
  });
  store.createWatch({
    name: "paused",
    url: "https://example.com/c",
    instruction: "x",
    trigger: DEFAULT_TRIGGER,
    nextCheckAt: past,
    paused: true,
  });

  const ids = store.dueWatches(new Date().toISOString()).map((w) => w.id);
  assert.deepEqual(ids, [due.id]);
  assert.ok(!ids.includes(later.id));
  store.close();
});

test("checks and cost aggregation", () => {
  const store = open();
  const watch = store.createWatch({
    name: "w",
    url: "https://example.com",
    instruction: "x",
    trigger: DEFAULT_TRIGGER,
  });
  const at = new Date().toISOString();
  store.recordCheck({
    watchId: watch.id,
    at,
    ok: true,
    state,
    confidence: state.confidence,
    contentHash: "abc",
    inputTokens: 10,
    outputTokens: 5,
    costUsd: 0.01,
    durationMs: 12,
  });
  store.recordCheck({
    watchId: watch.id,
    at,
    ok: false,
    error: "boom",
    durationMs: 3,
  });

  assert.equal(store.listChecks(watch.id).length, 2);
  assert.equal(store.countChecksSince(watch.id, at), 2);
  assert.ok(Math.abs(store.sumCostSince(watch.id, at) - 0.01) < 1e-9);
  store.close();
});

test("alert outbox transitions", () => {
  const store = open();
  const watch = store.createWatch({
    name: "w",
    url: "https://example.com",
    instruction: "x",
    trigger: DEFAULT_TRIGGER,
  });
  const alert = store.addAlert({
    watchId: watch.id,
    checkId: null,
    kind: "trigger",
    reason: "available eq true",
    state,
  });
  assert.equal(store.pendingAlerts(new Date().toISOString(), 5).length, 1);

  store.markAlertFailed(alert.id, "nope", new Date().toISOString());
  const failed = store.getAlert(alert.id);
  assert.equal(failed?.attempts, 1);
  assert.equal(failed?.lastError, "nope");

  store.markAlertDelivered(alert.id);
  const delivered = store.getAlert(alert.id);
  assert.equal(delivered?.delivered, true);
  assert.equal(store.pendingAlerts(new Date().toISOString(), 5).length, 0);
  store.close();
});

test("reopen persists watches", () => {
  const path = `/tmp/watches-store-${process.pid}-${Date.now()}.db`;
  const first = WatchStore.open(path);
  const watch = first.createWatch({
    name: "persisted",
    url: "https://example.com",
    instruction: "x",
    trigger: DEFAULT_TRIGGER,
  });
  first.close();

  const second = WatchStore.open(path);
  assert.equal(second.getWatch(watch.id)?.name, "persisted");
  second.close();
});
