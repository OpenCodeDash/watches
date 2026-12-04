import assert from "node:assert/strict";
import { test } from "node:test";
import { HostRateLimiter } from "../src/util/rate-limit.ts";

test("spaces requests to the same host", async () => {
  let clock = 0;
  const slept: number[] = [];
  const limiter = new HostRateLimiter(1_000, {
    now: () => clock,
    sleep: async (ms) => {
      slept.push(ms);
      clock += ms;
    },
  });

  await limiter.wait("https://example.com/a");
  clock += 200;
  await limiter.wait("https://example.com/b");
  assert.deepEqual(slept, [800]);

  await limiter.wait("https://other.com/a");
  assert.deepEqual(slept, [800]);
});

test("is disabled when the gap is zero", async () => {
  let slept = 0;
  const limiter = new HostRateLimiter(0, {
    now: () => 0,
    sleep: async (ms) => {
      slept += ms;
    },
  });
  await limiter.wait("https://example.com/a");
  await limiter.wait("https://example.com/b");
  assert.equal(slept, 0);
});
