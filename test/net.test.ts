import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSafeHttpUrl } from "../src/util/net.ts";

const resolvePublic = async () => ["93.184.216.34"];

test("allows a public https URL", async () => {
  const url = await assertSafeHttpUrl("https://example.com/path", {
    resolve: resolvePublic,
  });
  assert.equal(url.hostname, "example.com");
});

test("blocks non-http protocols", async () => {
  await assert.rejects(
    () => assertSafeHttpUrl("file:///etc/passwd", { resolve: resolvePublic }),
    /unsupported protocol/,
  );
});

test("blocks localhost and local names", async () => {
  for (const host of [
    "localhost",
    "foo.localhost",
    "foo.local",
    "foo.internal",
  ]) {
    await assert.rejects(
      () => assertSafeHttpUrl(`http://${host}/`, { resolve: resolvePublic }),
      /blocked host/,
      host,
    );
  }
});

test("blocks private IPv4 literals", async () => {
  for (const ip of [
    "127.0.0.1",
    "10.0.0.1",
    "192.168.1.1",
    "172.16.0.1",
    "169.254.1.1",
    "100.64.0.1",
  ]) {
    await assert.rejects(
      () => assertSafeHttpUrl(`http://${ip}/`, { resolve: resolvePublic }),
      /blocked private address/,
      ip,
    );
  }
});

test("blocks private IPv6 literals", async () => {
  for (const ip of ["::1", "fd00::1", "fe80::1"]) {
    await assert.rejects(
      () => assertSafeHttpUrl(`http://[${ip}]/`, { resolve: resolvePublic }),
      /blocked private address/,
      ip,
    );
  }
});

test("blocks DNS names that resolve to private addresses", async () => {
  await assert.rejects(
    () =>
      assertSafeHttpUrl("https://evil.example/", {
        resolve: async () => ["10.1.2.3"],
      }),
    /blocked private address/,
  );
});

test("enforces allowedHosts", async () => {
  await assert.rejects(
    () =>
      assertSafeHttpUrl("https://example.com/", {
        allowedHosts: ["ikea.com"],
        resolve: resolvePublic,
      }),
    /host not allowed/,
  );

  const url = await assertSafeHttpUrl("https://www.ikea.com/nz/", {
    allowedHosts: ["ikea.com"],
    resolve: resolvePublic,
  });
  assert.equal(url.hostname, "www.ikea.com");
});
