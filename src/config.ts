export interface Config {
  root: string;
  host: string;
  port: number;
  token?: string;
  gotifyUrl?: string;
  gotifyToken?: string;
  routerBaseUrl: string;
  routerApiKey?: string;
  model: string;
  chromePath?: string;
  headless: boolean;
  concurrency: number;
  minConfidence: number;
  inputCostPer1k: number;
  outputCostPer1k: number;
  schedulerTickMs: number;
  outboxTickMs: number;
  outboxMaxAttempts: number;
  maxJsonLdChars: number;
  maxTextChars: number;
  hostMinGapMs: number;
}

function numberFrom(
  value: string | undefined,
  fallback: number,
  name: string,
  options: { min?: number; max?: number } = {},
): number {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`${name} must be a number`);
  }
  if (options.min !== undefined && parsed < options.min) {
    throw new Error(`${name} must be >= ${options.min}`);
  }
  if (options.max !== undefined && parsed > options.max) {
    throw new Error(`${name} must be <= ${options.max}`);
  }
  return parsed;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = numberFrom(env.WATCHES_PORT, 7333, "WATCHES_PORT", {
    min: 0,
    max: 65535,
  });
  const concurrency = numberFrom(
    env.WATCHES_CONCURRENCY,
    2,
    "WATCHES_CONCURRENCY",
    { min: 1 },
  );

  return {
    root: env.WATCHES_ROOT ?? "watches-data",
    host: env.WATCHES_HOST ?? "127.0.0.1",
    port,
    token: env.WATCHES_TOKEN,
    gotifyUrl: env.GOTIFY_URL,
    gotifyToken: env.GOTIFY_TOKEN,
    routerBaseUrl: env.ROUTER_BASE_URL ?? "http://192.168.68.51:3005/v1",
    routerApiKey: env.ROUTER_API_KEY,
    model: env.WATCH_MODEL ?? "opencode-go-gpt-5.6-luna",
    chromePath: env.CHROME_PATH,
    headless: env.WATCHES_HEADLESS !== "0",
    concurrency,
    minConfidence: numberFrom(
      env.WATCH_MIN_CONFIDENCE,
      0.5,
      "WATCH_MIN_CONFIDENCE",
      { min: 0, max: 1 },
    ),
    inputCostPer1k: numberFrom(
      env.WATCH_INPUT_COST_PER_1K,
      0,
      "WATCH_INPUT_COST_PER_1K",
      { min: 0 },
    ),
    outputCostPer1k: numberFrom(
      env.WATCH_OUTPUT_COST_PER_1K,
      0,
      "WATCH_OUTPUT_COST_PER_1K",
      { min: 0 },
    ),
    schedulerTickMs: numberFrom(
      env.WATCHES_SCHEDULER_TICK_MS,
      15_000,
      "WATCHES_SCHEDULER_TICK_MS",
      { min: 1_000 },
    ),
    outboxTickMs: numberFrom(
      env.WATCHES_OUTBOX_TICK_MS,
      30_000,
      "WATCHES_OUTBOX_TICK_MS",
      { min: 1_000 },
    ),
    outboxMaxAttempts: numberFrom(
      env.WATCHES_OUTBOX_MAX_ATTEMPTS,
      5,
      "WATCHES_OUTBOX_MAX_ATTEMPTS",
      { min: 1 },
    ),
    maxJsonLdChars: numberFrom(
      env.WATCHES_MAX_JSONLD_CHARS,
      6_000,
      "WATCHES_MAX_JSONLD_CHARS",
      { min: 0 },
    ),
    maxTextChars: numberFrom(
      env.WATCHES_MAX_TEXT_CHARS,
      8_000,
      "WATCHES_MAX_TEXT_CHARS",
      { min: 0 },
    ),
    hostMinGapMs: numberFrom(
      env.WATCHES_HOST_MIN_GAP_MS,
      5_000,
      "WATCHES_HOST_MIN_GAP_MS",
      { min: 0 },
    ),
  };
}
