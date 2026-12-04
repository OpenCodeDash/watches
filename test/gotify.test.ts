import assert from "node:assert/strict";
import { test } from "node:test";
import { GotifyNotifier } from "../src/notify/gotify.ts";

test("posts to gotify with the app key and click-through URL", async () => {
  let captured: { url: string; init: RequestInit } | null = null;
  const fetchImpl = (async (
    url: string | URL | Request,
    init?: RequestInit,
  ) => {
    captured = { url: String(url), init: init ?? {} };
    return new Response("", { status: 200 });
  }) as typeof fetch;

  const notifier = new GotifyNotifier({
    baseUrl: "https://gotify.example/",
    token: "app-token",
    fetchImpl,
  });
  await notifier.send({
    title: "Thing: back in stock",
    message: "Now: available",
    priority: 5,
    url: "https://example.com/thing",
  });

  assert.equal(captured!.url, "https://gotify.example/message");
  const headers = captured!.init.headers as Record<string, string>;
  assert.equal(headers["X-Gotify-Key"], "app-token");
  const body = JSON.parse(String(captured!.init.body)) as Record<string, any>;
  assert.equal(body.title, "Thing: back in stock");
  assert.equal(body.priority, 5);
  assert.equal(
    body.extras["client::notification"].click.url,
    "https://example.com/thing",
  );
});

test("surfaces a failed delivery", async () => {
  const fetchImpl = (async () =>
    new Response("boom", { status: 500 })) as typeof fetch;
  const notifier = new GotifyNotifier({
    baseUrl: "https://gotify.example",
    token: "app-token",
    fetchImpl,
  });
  await assert.rejects(
    () =>
      notifier.send({ title: "t", message: "m", priority: 1 }),
    /gotify 500: boom/,
  );
});

test("throws when gotify is not configured", async () => {
  const notifier = new GotifyNotifier({});
  await assert.rejects(
    () => notifier.send({ title: "t", message: "m", priority: 1 }),
    /not configured/,
  );
});

test("redacts the token from errors", async () => {
  const token = "gtfya.secret-token";
  const fetchImpl = (async () => {
    throw new Error(`network failed for ${token}`);
  }) as typeof fetch;
  const notifier = new GotifyNotifier({
    baseUrl: "https://gotify.example",
    token,
    fetchImpl,
  });
  await assert.rejects(
    () => notifier.send({ title: "t", message: "m", priority: 1 }),
    (error: Error) => {
      assert.ok(!error.message.includes(token));
      assert.match(error.message, /\[redacted\]/);
      return true;
    },
  );
});
