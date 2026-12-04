import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultBrowserConfig } from "../src/browser/mcp.ts";

function withEnv(
  name: string,
  value: string | undefined,
  run: () => void,
): void {
  const previous = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  try {
    run();
  } finally {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  }
}

test("adds Chrome no-sandbox flags when requested", () => {
  withEnv("WATCHES_NO_SANDBOX", "1", () => {
    const config = defaultBrowserConfig();
    assert.ok(config.args.includes("--chromeArg=--no-sandbox"));
    assert.ok(config.args.includes("--chromeArg=--disable-setuid-sandbox"));
  });
});

test("passes extra Chrome arguments through", () => {
  withEnv("WATCHES_CHROME_ARGS", "--disable-dev-shm-usage, --disable-gpu", () => {
    const config = defaultBrowserConfig();
    assert.ok(config.args.includes("--chromeArg=--disable-dev-shm-usage"));
    assert.ok(config.args.includes("--chromeArg=--disable-gpu"));
  });
});
