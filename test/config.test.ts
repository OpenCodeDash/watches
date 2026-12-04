import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../src/config.ts";

test("loadConfig applies defaults", () => {
  const config = loadConfig({});
  assert.equal(config.root, "watches-data");
  assert.equal(config.host, "127.0.0.1");
  assert.equal(config.port, 7333);
  assert.equal(config.concurrency, 2);
  assert.equal(config.headless, true);
  assert.equal(config.token, undefined);
});

test("loadConfig reads overrides", () => {
  const config = loadConfig({
    WATCHES_ROOT: "/var/lib/watches",
    WATCHES_HOST: "0.0.0.0",
    WATCHES_PORT: "9000",
    WATCHES_CONCURRENCY: "3",
    WATCHES_HEADLESS: "0",
    WATCHES_TOKEN: "secret",
    WATCH_MODEL: "cheap-model",
    GOTIFY_URL: "https://gotify.example",
    GOTIFY_TOKEN: "app-token",
  });

  assert.equal(config.root, "/var/lib/watches");
  assert.equal(config.host, "0.0.0.0");
  assert.equal(config.port, 9000);
  assert.equal(config.concurrency, 3);
  assert.equal(config.headless, false);
  assert.equal(config.token, "secret");
  assert.equal(config.model, "cheap-model");
  assert.equal(config.gotifyUrl, "https://gotify.example");
  assert.equal(config.gotifyToken, "app-token");
});

test("loadConfig rejects invalid numbers", () => {
  assert.throws(() => loadConfig({ WATCHES_PORT: "nope" }));
  assert.throws(() => loadConfig({ WATCHES_PORT: "70000" }));
  assert.throws(() => loadConfig({ WATCHES_CONCURRENCY: "0" }));
});
