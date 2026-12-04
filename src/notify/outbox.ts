import type { WatchStore } from "../store.ts";
import type { Alert, Watch, WatchState } from "../types.ts";
import type { Notification, Notifier } from "./gotify.ts";

export interface OutboxOptions {
  intervalMs: number;
  maxAttempts: number;
  now?: () => Date;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function money(value: number | null, currency: string | null): string {
  if (value === null) return "unknown";
  return currency ? `${value} ${currency}` : String(value);
}

function describeState(state: WatchState | null): string {
  if (!state) return "unknown";
  const parts: string[] = [];
  if (state.available !== null) {
    parts.push(state.available ? "available" : "not available");
  }
  if (state.price !== null) parts.push(`price ${money(state.price, state.currency)}`);
  if (state.originalPrice !== null) {
    parts.push(`was ${money(state.originalPrice, state.currency)}`);
  }
  if (state.status) parts.push(`status ${state.status}`);
  if (state.note) parts.push(state.note);
  return parts.join(" · ") || "no details";
}

export class AlertOutbox {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly store: WatchStore,
    private readonly notifier: Notifier,
    private readonly options: OutboxOptions,
  ) {}

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.flush(), this.options.intervalMs);
    void this.flush();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async flush(): Promise<void> {
    const at = this.now();
    const pending = this.store.pendingAlerts(
      at.toISOString(),
      this.options.maxAttempts,
    );
    for (const alert of pending) {
      await this.deliver(alert.id);
    }
  }

  async deliver(id: number): Promise<void> {
    const alert = this.store.getAlert(id);
    if (!alert || alert.delivered) return;
    const watch = this.store.getWatch(alert.watchId);
    if (!watch) return;

    try {
      await this.notifier.send(this.notification(watch, alert));
      this.store.markAlertDelivered(id, this.now().toISOString());
    } catch (error) {
      const attempts = alert.attempts + 1;
      const backoffMs = Math.min(60_000 * 2 ** attempts, 6 * 3_600_000);
      const next = new Date(this.now().getTime() + backoffMs).toISOString();
      this.store.markAlertFailed(id, errorText(error), next);
    }
  }

  notification(watch: Watch, alert: Alert): Notification {
    const state = alert.state ?? watch.lastState;
    const detail = describeState(state);
    if (alert.kind === "trigger") {
      return {
        title: `${watch.name}: ${triggerTitle(state)}`,
        message: [
          `${watch.name} triggered (${String(alert.reason ?? "condition met")}).`,
          `Now: ${detail}`,
          watch.url,
        ].join("\n"),
        priority: watch.notify.priority,
        url: watch.url,
      };
    }
    if (alert.kind === "unknown") {
      return {
        title: `${watch.name}: can't determine state`,
        message: [
          `The last ${watch.consecutiveUnknowns} checks could not read a confident state.`,
          detail,
          watch.url,
        ].join("\n"),
        priority: Math.max(3, watch.notify.priority),
        url: watch.url,
      };
    }
    return {
      title: `${watch.name}: watch degraded`,
      message: [
        String(alert.reason ?? "repeated check failures"),
        watch.url,
      ].join("\n"),
      priority: Math.max(3, watch.notify.priority),
      url: watch.url,
    };
  }
}

function triggerTitle(state: WatchState | null): string {
  if (state?.available === true) return "back in stock";
  if (state?.price !== null && state?.originalPrice !== null) {
    return "price dropped";
  }
  if (state?.status) return state.status;
  return "condition met";
}
