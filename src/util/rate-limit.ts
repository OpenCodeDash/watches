export interface RateLimitDeps {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** Space out requests to the same host so watches do not hammer a site. */
export class HostRateLimiter {
  private readonly last = new Map<string, number>();
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    private readonly minGapMs: number,
    deps: RateLimitDeps = {},
  ) {
    this.now = deps.now ?? Date.now;
    this.sleep =
      deps.sleep ??
      ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async wait(url: string): Promise<void> {
    if (this.minGapMs <= 0) return;
    const host = new URL(url).hostname;
    const last = this.last.get(host);
    if (last !== undefined) {
      const delay = this.minGapMs - (this.now() - last);
      if (delay > 0) await this.sleep(delay);
    }
    this.last.set(host, this.now());
  }
}
