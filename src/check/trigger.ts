import type {
  TriggerCondition,
  TriggerSpec,
  UnknownPolicy,
  WatchState,
} from "../types.ts";

export interface TriggerEvaluation {
  fire: boolean;
  armed: boolean;
  reason: string | null;
}

function fieldValue(
  state: WatchState | null,
  field: string,
): unknown {
  if (!state) return undefined;
  return (state as unknown as Record<string, unknown>)[field];
}

function number(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function compare(
  condition: TriggerCondition,
  current: WatchState,
  previous: WatchState | null,
  baseline: WatchState | null,
): boolean {
  const left = fieldValue(current, condition.field);
  const reference =
    condition.vs ??
    (condition.op === "changed"
      ? "previous"
      : condition.op === "dropped_pct"
        ? "baseline"
        : undefined);
  const right =
    reference === "previous"
      ? fieldValue(previous, condition.field)
      : reference === "baseline"
        ? fieldValue(baseline, condition.field)
        : condition.value;
  const referenced = reference !== undefined;

  switch (condition.op) {
    case "eq":
      return left === right;
    case "neq":
      return left !== right;
    case "gt": {
      const a = number(left);
      const b = number(right);
      return a !== null && b !== null && a > b;
    }
    case "gte": {
      const a = number(left);
      const b = number(right);
      return a !== null && b !== null && a >= b;
    }
    case "lt": {
      const a = number(left);
      const b = number(right);
      return a !== null && b !== null && a < b;
    }
    case "lte": {
      const a = number(left);
      const b = number(right);
      return a !== null && b !== null && a <= b;
    }
    case "contains":
      return (
        typeof left === "string" &&
        typeof right === "string" &&
        left.includes(right)
      );
    case "exists":
      return left !== null && left !== undefined;
    case "changed":
      if (referenced && right === undefined) return false;
      return JSON.stringify(left) !== JSON.stringify(right);
    case "dropped_pct": {
      const pct = number(condition.value);
      const a = number(left);
      const b = number(right);
      if (pct === null || a === null || b === null || b === 0) return false;
      return a <= b * (1 - pct / 100);
    }
  }
}

function describe(conditions: TriggerCondition[]): string {
  return conditions
    .map((condition) => {
      const target = condition.vs
        ? `${condition.vs}.${condition.field}`
        : JSON.stringify(condition.value);
      return `${condition.field} ${condition.op} ${target}`;
    })
    .join(" and ");
}

export function evaluateTrigger(input: {
  spec: TriggerSpec;
  current: WatchState;
  previous: WatchState | null;
  baseline: WatchState | null;
  armed: boolean;
  lastNotifiedAt: string | null;
  now: Date;
}): TriggerEvaluation {
  const met = input.spec.all.every((condition) =>
    compare(
      condition,
      input.current,
      input.previous,
      input.baseline ?? input.current,
    ),
  );

  if (!met) return { fire: false, armed: true, reason: null };
  if (!input.armed) return { fire: false, armed: false, reason: null };

  const cooldown = input.spec.cooldownMinutes ?? 0;
  if (cooldown > 0 && input.lastNotifiedAt) {
    const elapsedMinutes =
      (input.now.getTime() - Date.parse(input.lastNotifiedAt)) / 60_000;
    if (Number.isFinite(elapsedMinutes) && elapsedMinutes < cooldown) {
      // It flapped inside the cooldown: swallow it and stay disarmed.
      return { fire: false, armed: false, reason: null };
    }
  }

  return {
    fire: true,
    armed: false,
    reason: describe(input.spec.all),
  };
}

export function shouldNotifyUnknown(input: {
  consecutiveUnknowns: number;
  policy: UnknownPolicy;
  lastUnknownNotifiedAt: string | null;
  now: Date;
}): boolean {
  if (input.consecutiveUnknowns < input.policy.notifyAfter) return false;
  if (!input.lastUnknownNotifiedAt) return true;
  const elapsedHours =
    (input.now.getTime() - Date.parse(input.lastUnknownNotifiedAt)) / 3_600_000;
  return (
    !Number.isFinite(elapsedHours) || elapsedHours >= input.policy.throttleHours
  );
}
