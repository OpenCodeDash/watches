import { Mutex } from "../util/mutex.ts";
import { assertSafeHttpUrl } from "../util/net.ts";
import { HostRateLimiter } from "../util/rate-limit.ts";
import {
  buildEvidence,
  type EvidenceLimits,
} from "../check/evidence.ts";
import type { CheckInputs, PageEvidence } from "../types.ts";
import { McpBrowser, type BrowserConfig, defaultBrowserConfig } from "./mcp.ts";

export interface BrowserProvider {
  read(url: string, inputs: CheckInputs): Promise<PageEvidence>;
  close(): Promise<void>;
}

interface RawPage {
  title?: unknown;
  jsonLd?: unknown;
  text?: unknown;
}

const PAGE_SCRIPT = `() => {
  const jsonLd = Array.from(
    document.querySelectorAll('script[type="application/ld+json"]')
  )
    .map((node) => node.textContent || "")
    .join("\\n")
    .trim();
  return {
    title: document.title || "",
    jsonLd,
    text: (document.body && document.body.innerText) || "",
  };
}`;

export class UnavailableBrowser implements BrowserProvider {
  constructor(private readonly error: Error) {}

  read(): Promise<PageEvidence> {
    return Promise.reject(this.error);
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

export class ChromiumBrowser implements BrowserProvider {
  private readonly mutex = new Mutex();
  private readonly limiter: HostRateLimiter;

  constructor(
    private readonly browser: McpBrowser,
    private readonly limits: EvidenceLimits,
    hostMinGapMs = 5_000,
  ) {
    this.limiter = new HostRateLimiter(hostMinGapMs);
  }

  static async connect(
    config: BrowserConfig = defaultBrowserConfig(),
    limits: EvidenceLimits = { maxJsonLdChars: 6_000, maxTextChars: 8_000 },
    hostMinGapMs = 5_000,
  ): Promise<ChromiumBrowser> {
    return new ChromiumBrowser(
      await McpBrowser.connect(config),
      limits,
      hostMinGapMs,
    );
  }

  read(url: string, inputs: CheckInputs): Promise<PageEvidence> {
    return this.mutex.run(async () => {
      const safeUrl = await assertSafeHttpUrl(url);
      await this.limiter.wait(safeUrl.toString());
      const page = await this.browser.newPage(safeUrl.toString());
      try {
        await page.waitFor(
          "() => document.readyState === 'complete'",
          20_000,
        );
        await new Promise((resolve) => setTimeout(resolve, 500));
        const raw = await page.evaluate<RawPage>(PAGE_SCRIPT);
        return buildEvidence({
          url: safeUrl.toString(),
          title: typeof raw?.title === "string" ? raw.title : "",
          jsonLd: typeof raw?.jsonLd === "string" ? raw.jsonLd : "",
          text: typeof raw?.text === "string" ? raw.text : "",
          inputs,
          limits: this.limits,
        });
      } finally {
        await page.close().catch(() => {});
      }
    });
  }

  async close(): Promise<void> {
    await this.browser.close();
  }
}
