export interface WatchVariant {
  name: string;
  available: boolean | null;
  price: number | null;
}

export interface WatchState {
  available: boolean | null;
  price: number | null;
  originalPrice: number | null;
  currency: string | null;
  status: string | null;
  title: string | null;
  note: string | null;
  confidence: number;
  variants: WatchVariant[];
}

export type TriggerOp =
  | "eq"
  | "neq"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "contains"
  | "exists"
  | "changed"
  | "dropped_pct";

export interface TriggerCondition {
  field: string;
  op: TriggerOp;
  value?: unknown;
  /** Compare against previous or baseline instead of a literal value. */
  vs?: "previous" | "baseline";
}

export interface TriggerSpec {
  mode: "edge";
  all: TriggerCondition[];
  cooldownMinutes?: number;
}

export interface UnknownPolicy {
  notifyAfter: number;
  throttleHours: number;
}

export interface NotifySpec {
  priority: number;
}

export interface BudgetSpec {
  maxChecksPerDay: number;
  maxInputTokens?: number;
  maxCostUsd?: number;
}

export interface CheckInputs {
  jsonld: boolean;
  title: boolean;
  text: boolean;
}

export interface Watch {
  id: string;
  name: string;
  url: string;
  instruction: string;
  stateSchema: Record<string, unknown>;
  inputs: CheckInputs;
  model: string | null;
  budget: BudgetSpec;
  trigger: TriggerSpec;
  notify: NotifySpec;
  unknown: UnknownPolicy;
  intervalMinutes: number;
  jitterPct: number;
  paused: boolean;
  nextCheckAt: string | null;
  lastCheckAt: string | null;
  lastState: WatchState | null;
  baselineState: WatchState | null;
  lastContentHash: string | null;
  lastSuccessAt: string | null;
  consecutiveUnknowns: number;
  consecutiveFailures: number;
  triggerArmed: boolean;
  lastNotifiedAt: string | null;
  lastUnknownNotifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NewWatch {
  name: string;
  url: string;
  instruction: string;
  stateSchema?: Record<string, unknown>;
  inputs?: Partial<CheckInputs>;
  model?: string | null;
  budget?: Partial<BudgetSpec>;
  trigger: TriggerSpec;
  notify?: Partial<NotifySpec>;
  unknown?: Partial<UnknownPolicy>;
  intervalMinutes?: number;
  jitterPct?: number;
  paused?: boolean;
  nextCheckAt?: string | null;
}

export type WatchPatch = Partial<
  Omit<
    Watch,
    | "id"
    | "createdAt"
    | "updatedAt"
    | "inputs"
    | "budget"
    | "notify"
    | "unknown"
  >
> & {
  inputs?: Partial<CheckInputs>;
  budget?: Partial<BudgetSpec>;
  notify?: Partial<NotifySpec>;
  unknown?: Partial<UnknownPolicy>;
};

export interface CheckRecord {
  id: number;
  watchId: string;
  at: string;
  ok: boolean;
  skipped: boolean;
  state: WatchState | null;
  confidence: number | null;
  contentHash: string | null;
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  error: string | null;
  durationMs: number;
}

export type AlertKind = "trigger" | "unknown" | "degraded";

export interface Alert {
  id: number;
  watchId: string;
  checkId: number | null;
  at: string;
  kind: AlertKind;
  reason: unknown;
  state: WatchState | null;
  delivered: boolean;
  attempts: number;
  lastError: string | null;
  deliveredAt: string | null;
  nextAttemptAt: string | null;
}

export interface SpecVersion {
  id: number;
  watchId: string;
  at: string;
  instruction: string;
  stateSchema: Record<string, unknown>;
  note: string | null;
}

export interface PageEvidence {
  url: string;
  title: string;
  jsonLd: string;
  text: string;
  contentHash: string;
}

export interface ExtractUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
}

export interface ExtractResult {
  state: WatchState;
  usage: ExtractUsage;
}

export interface AlertInput {
  watchId: string;
  checkId: number | null;
  kind: AlertKind;
  reason: unknown;
  state: WatchState | null;
}

export const DEFAULT_STATE_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    available: { anyOf: [{ type: "boolean" }, { type: "null" }] },
    price: { anyOf: [{ type: "number" }, { type: "null" }] },
    originalPrice: { anyOf: [{ type: "number" }, { type: "null" }] },
    currency: { anyOf: [{ type: "string" }, { type: "null" }] },
    status: { anyOf: [{ type: "string" }, { type: "null" }] },
    title: { anyOf: [{ type: "string" }, { type: "null" }] },
    note: { anyOf: [{ type: "string" }, { type: "null" }] },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    variants: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          available: { anyOf: [{ type: "boolean" }, { type: "null" }] },
          price: { anyOf: [{ type: "number" }, { type: "null" }] },
        },
        required: ["name", "available", "price"],
        additionalProperties: false,
      },
    },
  },
  required: [
    "available",
    "price",
    "originalPrice",
    "currency",
    "status",
    "title",
    "note",
    "confidence",
    "variants",
  ],
  additionalProperties: false,
};

export const DEFAULT_INPUTS: CheckInputs = {
  jsonld: true,
  title: true,
  text: true,
};

export const DEFAULT_BUDGET: BudgetSpec = {
  maxChecksPerDay: 48,
};

export const DEFAULT_TRIGGER: TriggerSpec = {
  mode: "edge",
  all: [{ field: "available", op: "eq", value: true }],
  cooldownMinutes: 30,
};

export const DEFAULT_UNKNOWN: UnknownPolicy = {
  notifyAfter: 3,
  throttleHours: 24,
};

export const DEFAULT_NOTIFY: NotifySpec = {
  priority: 5,
};
