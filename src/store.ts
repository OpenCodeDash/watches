import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  DEFAULT_BUDGET,
  DEFAULT_INPUTS,
  DEFAULT_NOTIFY,
  DEFAULT_STATE_SCHEMA,
  DEFAULT_TRIGGER,
  DEFAULT_UNKNOWN,
  type Alert,
  type AlertInput,
  type CheckRecord,
  type NewWatch,
  type SpecVersion,
  type Watch,
  type WatchPatch,
  type WatchState,
} from "./types.ts";

type Row = Record<string, unknown>;

const nowIso = () => new Date().toISOString();

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string") return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function slug(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "watch"
  );
}

function rowToWatch(row: Row): Watch {
  return {
    id: String(row.id),
    name: String(row.name),
    url: String(row.url),
    instruction: String(row.instruction),
    stateSchema: parseJson<Record<string, unknown>>(
      row.state_schema_json,
      DEFAULT_STATE_SCHEMA,
    ),
    inputs: parseJson(row.inputs_json, DEFAULT_INPUTS),
    model: row.model === null || row.model === undefined ? null : String(row.model),
    budget: parseJson(row.budget_json, DEFAULT_BUDGET),
    trigger: parseJson(row.trigger_json, DEFAULT_TRIGGER),
    notify: parseJson(row.notify_json, DEFAULT_NOTIFY),
    unknown: parseJson(row.unknown_json, DEFAULT_UNKNOWN),
    intervalMinutes: Number(row.interval_minutes),
    jitterPct: Number(row.jitter_pct),
    paused: Number(row.paused) === 1,
    nextCheckAt: row.next_check_at === null ? null : String(row.next_check_at),
    lastCheckAt: row.last_check_at === null ? null : String(row.last_check_at),
    lastState: parseJson<WatchState | null>(row.last_state_json, null),
    baselineState: parseJson<WatchState | null>(row.baseline_state_json, null),
    lastContentHash:
      row.last_content_hash === null ? null : String(row.last_content_hash),
    lastSuccessAt:
      row.last_success_at === null ? null : String(row.last_success_at),
    consecutiveUnknowns: Number(row.consecutive_unknowns),
    consecutiveFailures: Number(row.consecutive_failures),
    triggerArmed: Number(row.trigger_armed) === 1,
    lastNotifiedAt:
      row.last_notified_at === null ? null : String(row.last_notified_at),
    lastUnknownNotifiedAt:
      row.last_unknown_notified_at === null
        ? null
        : String(row.last_unknown_notified_at),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function rowToCheck(row: Row): CheckRecord {
  return {
    id: Number(row.id),
    watchId: String(row.watch_id),
    at: String(row.at),
    ok: Number(row.ok) === 1,
    skipped: Number(row.skipped) === 1,
    state: parseJson<WatchState | null>(row.state_json, null),
    confidence: row.confidence === null ? null : Number(row.confidence),
    contentHash: row.content_hash === null ? null : String(row.content_hash),
    model: row.model === null ? null : String(row.model),
    inputTokens: row.input_tokens === null ? null : Number(row.input_tokens),
    outputTokens: row.output_tokens === null ? null : Number(row.output_tokens),
    costUsd: row.cost_usd === null ? null : Number(row.cost_usd),
    error: row.error === null ? null : String(row.error),
    durationMs: Number(row.duration_ms),
  };
}

function rowToAlert(row: Row): Alert {
  return {
    id: Number(row.id),
    watchId: String(row.watch_id),
    checkId: row.check_id === null ? null : Number(row.check_id),
    at: String(row.at),
    kind: String(row.kind) as Alert["kind"],
    reason: parseJson<unknown>(row.reason_json, null),
    state: parseJson<WatchState | null>(row.state_json, null),
    delivered: Number(row.delivered) === 1,
    attempts: Number(row.attempts),
    lastError: row.last_error === null ? null : String(row.last_error),
    deliveredAt:
      row.delivered_at === null ? null : String(row.delivered_at),
    nextAttemptAt:
      row.next_attempt_at === null ? null : String(row.next_attempt_at),
  };
}

function rowToSpec(row: Row): SpecVersion {
  return {
    id: Number(row.id),
    watchId: String(row.watch_id),
    at: String(row.at),
    instruction: String(row.instruction),
    stateSchema: parseJson<Record<string, unknown>>(
      row.state_schema_json,
      DEFAULT_STATE_SCHEMA,
    ),
    note: row.note === null ? null : String(row.note),
  };
}

export interface NewCheck {
  watchId: string;
  at: string;
  ok: boolean;
  skipped?: boolean;
  state?: WatchState | null;
  confidence?: number | null;
  contentHash?: string | null;
  model?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  costUsd?: number | null;
  error?: string | null;
  durationMs: number;
}

export class WatchStore {
  private readonly db: DatabaseSync;

  private constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS watch (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        url TEXT NOT NULL,
        instruction TEXT NOT NULL,
        state_schema_json TEXT NOT NULL,
        inputs_json TEXT NOT NULL,
        model TEXT,
        budget_json TEXT NOT NULL,
        trigger_json TEXT NOT NULL,
        notify_json TEXT NOT NULL,
        unknown_json TEXT NOT NULL,
        interval_minutes INTEGER NOT NULL,
        jitter_pct REAL NOT NULL,
        paused INTEGER NOT NULL DEFAULT 0,
        next_check_at TEXT,
        last_check_at TEXT,
        last_state_json TEXT,
        baseline_state_json TEXT,
        last_content_hash TEXT,
        last_success_at TEXT,
        consecutive_unknowns INTEGER NOT NULL DEFAULT 0,
        consecutive_failures INTEGER NOT NULL DEFAULT 0,
        trigger_armed INTEGER NOT NULL DEFAULT 1,
        last_notified_at TEXT,
        last_unknown_notified_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS watch_due ON watch(paused, next_check_at);

      CREATE TABLE IF NOT EXISTS check_record (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        watch_id TEXT NOT NULL REFERENCES watch(id) ON DELETE CASCADE,
        at TEXT NOT NULL,
        ok INTEGER NOT NULL,
        skipped INTEGER NOT NULL DEFAULT 0,
        state_json TEXT,
        confidence REAL,
        content_hash TEXT,
        model TEXT,
        input_tokens INTEGER,
        output_tokens INTEGER,
        cost_usd REAL,
        error TEXT,
        duration_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS check_record_watch
        ON check_record(watch_id, id DESC);

      CREATE TABLE IF NOT EXISTS alert (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        watch_id TEXT NOT NULL REFERENCES watch(id) ON DELETE CASCADE,
        check_id INTEGER,
        at TEXT NOT NULL,
        kind TEXT NOT NULL,
        reason_json TEXT NOT NULL,
        state_json TEXT,
        delivered INTEGER NOT NULL DEFAULT 0,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        delivered_at TEXT,
        next_attempt_at TEXT
      );
      CREATE INDEX IF NOT EXISTS alert_pending
        ON alert(delivered, next_attempt_at);

      CREATE TABLE IF NOT EXISTS spec_version (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        watch_id TEXT NOT NULL REFERENCES watch(id) ON DELETE CASCADE,
        at TEXT NOT NULL,
        instruction TEXT NOT NULL,
        state_schema_json TEXT NOT NULL,
        note TEXT
      );
      CREATE INDEX IF NOT EXISTS spec_watch ON spec_version(watch_id, id DESC);
    `);
  }

  static open(path: string): WatchStore {
    return new WatchStore(path);
  }

  close(): void {
    this.db.close();
  }

  createWatch(input: NewWatch, at = nowIso()): Watch {
    const id = `${slug(input.name)}-${randomUUID().slice(0, 6)}`;
    const watch: Watch = {
      id,
      name: input.name,
      url: input.url,
      instruction: input.instruction,
      stateSchema: input.stateSchema ?? DEFAULT_STATE_SCHEMA,
      inputs: { ...DEFAULT_INPUTS, ...input.inputs },
      model: input.model ?? null,
      budget: { ...DEFAULT_BUDGET, ...input.budget },
      trigger: input.trigger,
      notify: { ...DEFAULT_NOTIFY, ...input.notify },
      unknown: { ...DEFAULT_UNKNOWN, ...input.unknown },
      intervalMinutes: input.intervalMinutes ?? 30,
      jitterPct: input.jitterPct ?? 10,
      paused: input.paused ?? false,
      nextCheckAt: input.nextCheckAt ?? at,
      lastCheckAt: null,
      lastState: null,
      baselineState: null,
      lastContentHash: null,
      lastSuccessAt: null,
      consecutiveUnknowns: 0,
      consecutiveFailures: 0,
      triggerArmed: true,
      lastNotifiedAt: null,
      lastUnknownNotifiedAt: null,
      createdAt: at,
      updatedAt: at,
    };
    this.writeWatch(watch);
    this.addSpecVersion(watch.id, watch.instruction, watch.stateSchema, "initial", at);
    return watch;
  }

  getWatch(id: string): Watch | null {
    const row = this.db.prepare("SELECT * FROM watch WHERE id = ?").get(id) as
      | Row
      | undefined;
    return row ? rowToWatch(row) : null;
  }

  listWatches(): Watch[] {
    const rows = this.db
      .prepare("SELECT * FROM watch ORDER BY created_at")
      .all() as Row[];
    return rows.map(rowToWatch);
  }

  updateWatch(id: string, patch: WatchPatch, at = nowIso()): Watch {
    const current = this.getWatch(id);
    if (!current) throw new Error(`watch ${id} not found`);
    const next: Watch = {
      ...current,
      ...patch,
      inputs: { ...current.inputs, ...(patch.inputs ?? {}) },
      budget: { ...current.budget, ...(patch.budget ?? {}) },
      notify: { ...current.notify, ...(patch.notify ?? {}) },
      unknown: { ...current.unknown, ...(patch.unknown ?? {}) },
      id: current.id,
      createdAt: current.createdAt,
      updatedAt: at,
    };
    this.writeWatch(next);
    if (
      patch.instruction !== undefined ||
      patch.stateSchema !== undefined
    ) {
      this.addSpecVersion(
        id,
        next.instruction,
        next.stateSchema,
        "updated",
        at,
      );
    }
    return next;
  }

  deleteWatch(id: string): boolean {
    const result = this.db.prepare("DELETE FROM watch WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }

  dueWatches(now: string): Watch[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM watch
         WHERE paused = 0 AND next_check_at IS NOT NULL AND next_check_at <= ?
         ORDER BY next_check_at`,
      )
      .all(now) as Row[];
    return rows.map(rowToWatch);
  }

  recordCheck(input: NewCheck): CheckRecord {
    const result = this.db
      .prepare(
        `INSERT INTO check_record (
           watch_id, at, ok, skipped, state_json, confidence, content_hash,
           model, input_tokens, output_tokens, cost_usd, error, duration_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.watchId,
        input.at,
        input.ok ? 1 : 0,
        input.skipped ? 1 : 0,
        input.state ? JSON.stringify(input.state) : null,
        input.confidence ?? null,
        input.contentHash ?? null,
        input.model ?? null,
        input.inputTokens ?? null,
        input.outputTokens ?? null,
        input.costUsd ?? null,
        input.error ?? null,
        input.durationMs,
      );
    const row = this.db
      .prepare("SELECT * FROM check_record WHERE id = ?")
      .get(Number(result.lastInsertRowid)) as Row;
    return rowToCheck(row);
  }

  listChecks(watchId: string, limit = 50): CheckRecord[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM check_record WHERE watch_id = ? ORDER BY id DESC LIMIT ?",
      )
      .all(watchId, limit) as Row[];
    return rows.map(rowToCheck);
  }

  countChecksSince(watchId: string, since: string): number {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS count FROM check_record WHERE watch_id = ? AND at >= ?",
      )
      .get(watchId, since) as Row;
    return Number(row.count);
  }

  sumCostSince(watchId: string, since: string): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(cost_usd), 0) AS total
         FROM check_record WHERE watch_id = ? AND at >= ?`,
      )
      .get(watchId, since) as Row;
    return Number(row.total);
  }

  addAlert(input: AlertInput, at = nowIso()): Alert {
    const result = this.db
      .prepare(
        `INSERT INTO alert (
           watch_id, check_id, at, kind, reason_json, state_json,
           delivered, attempts, next_attempt_at
         ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?)`,
      )
      .run(
        input.watchId,
        input.checkId,
        at,
        input.kind,
        JSON.stringify(input.reason ?? null),
        input.state ? JSON.stringify(input.state) : null,
        at,
      );
    const row = this.db
      .prepare("SELECT * FROM alert WHERE id = ?")
      .get(Number(result.lastInsertRowid)) as Row;
    return rowToAlert(row);
  }

  listAlerts(watchId: string, limit = 50): Alert[] {
    const rows = this.db
      .prepare("SELECT * FROM alert WHERE watch_id = ? ORDER BY id DESC LIMIT ?")
      .all(watchId, limit) as Row[];
    return rows.map(rowToAlert);
  }

  pendingAlerts(now: string, maxAttempts: number, limit = 20): Alert[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM alert
         WHERE delivered = 0 AND attempts < ? AND next_attempt_at <= ?
         ORDER BY next_attempt_at
         LIMIT ?`,
      )
      .all(maxAttempts, now, limit) as Row[];
    return rows.map(rowToAlert);
  }

  getAlert(id: number): Alert | null {
    const row = this.db.prepare("SELECT * FROM alert WHERE id = ?").get(id) as
      | Row
      | undefined;
    return row ? rowToAlert(row) : null;
  }

  markAlertDelivered(id: number, at = nowIso()): void {
    this.db
      .prepare(
        `UPDATE alert
         SET delivered = 1, attempts = attempts + 1, delivered_at = ?,
             last_error = NULL, next_attempt_at = NULL
         WHERE id = ?`,
      )
      .run(at, id);
  }

  markAlertFailed(id: number, error: string, nextAttemptAt: string): void {
    this.db
      .prepare(
        `UPDATE alert
         SET attempts = attempts + 1, last_error = ?, next_attempt_at = ?
         WHERE id = ?`,
      )
      .run(error.slice(0, 500), nextAttemptAt, id);
  }

  addSpecVersion(
    watchId: string,
    instruction: string,
    stateSchema: Record<string, unknown>,
    note: string | null,
    at = nowIso(),
  ): void {
    this.db
      .prepare(
        `INSERT INTO spec_version (
           watch_id, at, instruction, state_schema_json, note
         ) VALUES (?, ?, ?, ?, ?)`,
      )
      .run(watchId, at, instruction, JSON.stringify(stateSchema), note);
  }

  listSpecVersions(watchId: string, limit = 20): SpecVersion[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM spec_version WHERE watch_id = ? ORDER BY id DESC LIMIT ?",
      )
      .all(watchId, limit) as Row[];
    return rows.map(rowToSpec);
  }

  private writeWatch(watch: Watch): void {
    this.db
      .prepare(
        `INSERT INTO watch (
           id, name, url, instruction, state_schema_json, inputs_json, model,
           budget_json, trigger_json, notify_json, unknown_json,
           interval_minutes, jitter_pct, paused, next_check_at, last_check_at,
           last_state_json, baseline_state_json, last_content_hash,
           last_success_at, consecutive_unknowns, consecutive_failures,
           trigger_armed, last_notified_at, last_unknown_notified_at,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           url = excluded.url,
           instruction = excluded.instruction,
           state_schema_json = excluded.state_schema_json,
           inputs_json = excluded.inputs_json,
           model = excluded.model,
           budget_json = excluded.budget_json,
           trigger_json = excluded.trigger_json,
           notify_json = excluded.notify_json,
           unknown_json = excluded.unknown_json,
           interval_minutes = excluded.interval_minutes,
           jitter_pct = excluded.jitter_pct,
           paused = excluded.paused,
           next_check_at = excluded.next_check_at,
           last_check_at = excluded.last_check_at,
           last_state_json = excluded.last_state_json,
           baseline_state_json = excluded.baseline_state_json,
           last_content_hash = excluded.last_content_hash,
           last_success_at = excluded.last_success_at,
           consecutive_unknowns = excluded.consecutive_unknowns,
           consecutive_failures = excluded.consecutive_failures,
           trigger_armed = excluded.trigger_armed,
           last_notified_at = excluded.last_notified_at,
           last_unknown_notified_at = excluded.last_unknown_notified_at,
           updated_at = excluded.updated_at`,
      )
      .run(
        watch.id,
        watch.name,
        watch.url,
        watch.instruction,
        JSON.stringify(watch.stateSchema),
        JSON.stringify(watch.inputs),
        watch.model,
        JSON.stringify(watch.budget),
        JSON.stringify(watch.trigger),
        JSON.stringify(watch.notify),
        JSON.stringify(watch.unknown),
        watch.intervalMinutes,
        watch.jitterPct,
        watch.paused ? 1 : 0,
        watch.nextCheckAt,
        watch.lastCheckAt,
        watch.lastState ? JSON.stringify(watch.lastState) : null,
        watch.baselineState ? JSON.stringify(watch.baselineState) : null,
        watch.lastContentHash,
        watch.lastSuccessAt,
        watch.consecutiveUnknowns,
        watch.consecutiveFailures,
        watch.triggerArmed ? 1 : 0,
        watch.lastNotifiedAt,
        watch.lastUnknownNotifiedAt,
        watch.createdAt,
        watch.updatedAt,
      );
  }
}
