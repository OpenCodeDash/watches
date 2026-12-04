#!/usr/bin/env node
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { defaultBrowserConfig } from "./browser/mcp.ts";
import {
  ChromiumBrowser,
  UnavailableBrowser,
  type BrowserProvider,
} from "./browser/session.ts";
import { PageStateExtractor } from "./check/extract.ts";
import { CheckRunner } from "./check/runner.ts";
import { loadConfig } from "./config.ts";
import { loadEnv } from "./env.ts";
import { WatchEvents } from "./events.ts";
import { ResponsesClient } from "./model/responses.ts";
import { GotifyNotifier } from "./notify/gotify.ts";
import { AlertOutbox } from "./notify/outbox.ts";
import { WatchScheduler } from "./scheduler.ts";
import { createAppServer } from "./server.ts";
import { WatchStore } from "./store.ts";

export async function start(): Promise<void> {
  loadEnv();
  const config = loadConfig();

  const store = WatchStore.open(join(config.root, "watches.db"));
  const events = new WatchEvents();

  const notifier = new GotifyNotifier({
    baseUrl: config.gotifyUrl,
    token: config.gotifyToken,
  });
  const outbox = new AlertOutbox(store, notifier, {
    intervalMs: config.outboxTickMs,
    maxAttempts: config.outboxMaxAttempts,
  });

  let browser: BrowserProvider;
  try {
    browser = await ChromiumBrowser.connect(
      defaultBrowserConfig(),
      {
        maxJsonLdChars: config.maxJsonLdChars,
        maxTextChars: config.maxTextChars,
      },
      config.hostMinGapMs,
    );
    console.log("browser connected");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`browser unavailable: ${message}`);
    browser = new UnavailableBrowser(new Error(message));
  }

  const client = new ResponsesClient({
    baseUrl: config.routerBaseUrl,
    apiKey: config.routerApiKey,
    timeoutMs: 120_000,
  });
  const extractor = new PageStateExtractor(client, {
    minConfidence: config.minConfidence,
    inputCostPer1k: config.inputCostPer1k,
    outputCostPer1k: config.outputCostPer1k,
  });

  const runner = new CheckRunner({
    store,
    browser,
    extractor,
    outbox,
    defaultModel: config.model,
    onEvent: (watchId, event) => events.emit(watchId, event),
  });
  const scheduler = new WatchScheduler({
    store,
    runner,
    concurrency: config.concurrency,
    tickMs: config.schedulerTickMs,
    onError: (error, watchId) => {
      console.error(
        `watch ${watchId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    },
  });

  const server = createAppServer({
    store,
    runner,
    scheduler,
    outbox,
    events,
    token: config.token,
  });
  const bound = await server.listen(config.port, config.host);
  console.log(`watches listening on http://${config.host}:${bound}`);

  if (!config.token) {
    console.warn("WATCHES_TOKEN is not set; the API is unauthenticated");
  }
  if (!config.gotifyUrl || !config.gotifyToken) {
    console.warn("GOTIFY_URL/GOTIFY_TOKEN are not set; alerts will stay pending");
  }

  scheduler.start();
  outbox.start();

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    scheduler.stop();
    outbox.stop();
    await server.close().catch(() => {});
    await browser.close().catch(() => {});
    store.close();
  };

  process.on("SIGINT", () => {
    void shutdown().finally(() => process.exit(0));
  });
  process.on("SIGTERM", () => {
    void shutdown().finally(() => process.exit(0));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void start().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
