import { BudgetError, type CheckRunner } from "./check/runner.ts";
import type { WatchStore } from "./store.ts";

export interface SchedulerOptions {
  store: WatchStore;
  runner: CheckRunner;
  concurrency: number;
  tickMs: number;
  now?: () => Date;
  onError?: (error: unknown, watchId: string) => void;
}

export class WatchScheduler {
  private timer: NodeJS.Timeout | null = null;
  private active = 0;
  private stopped = false;
  private readonly queue: string[] = [];
  private readonly queued = new Set<string>();

  constructor(private readonly options: SchedulerOptions) {}

  start(): void {
    if (this.timer) return;
    this.stopped = false;
    this.timer = setInterval(() => this.tick(), this.options.tickMs);
    this.tick();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  tick(): void {
    if (this.stopped) return;
    const now = (this.options.now?.() ?? new Date()).toISOString();
    for (const watch of this.options.store.dueWatches(now)) {
      if (!this.queued.has(watch.id)) {
        this.queued.add(watch.id);
        this.queue.push(watch.id);
      }
    }
    this.pump();
  }

  async waitForIdle(): Promise<void> {
    while (this.active > 0 || this.queue.length > 0) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  private pump(): void {
    while (this.active < this.options.concurrency && this.queue.length > 0) {
      const id = this.queue.shift();
      if (!id) break;
      this.active += 1;
      void this.options.runner
        .run(id, "scheduled")
        .catch((error: unknown) => {
          if (error instanceof BudgetError) {
            const watch = this.options.store.getWatch(id);
            if (watch) {
              this.options.store.updateWatch(
                id,
                {
                  nextCheckAt:
                    error.nextCheckAt ??
                    new Date(
                      Date.now() + watch.intervalMinutes * 60_000,
                    ).toISOString(),
                },
                new Date().toISOString(),
              );
            }
          }
          this.options.onError?.(error, id);
        })
        .finally(() => {
          this.active -= 1;
          this.queued.delete(id);
          this.pump();
        });
    }
  }
}
