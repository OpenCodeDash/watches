import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseEvaluateResult,
  parseSelectedPageId,
} from "../src/browser/mcp.ts";

test("parseSelectedPageId returns the selected page", () => {
  const text = "1: page one\n2: page two [selected]\n3: page three";
  assert.equal(parseSelectedPageId(text), 2);
});

test("parseSelectedPageId falls back to the last page", () => {
  assert.equal(parseSelectedPageId("1: one\n2: two"), 2);
  assert.equal(parseSelectedPageId("no pages"), null);
});

test("parseEvaluateResult parses fenced JSON", () => {
  assert.deepEqual(parseEvaluateResult('```json\n{"a":1}\n```'), { a: 1 });
});

test("parseEvaluateResult parses inline JSON", () => {
  assert.deepEqual(parseEvaluateResult('{"a":1}'), { a: 1 });
});

test("parseEvaluateResult parses a JSON string result", () => {
  assert.deepEqual(parseEvaluateResult(JSON.stringify('{"a":1}')), { a: 1 });
});

test("parseEvaluateResult returns raw text when not JSON", () => {
  assert.equal(parseEvaluateResult("hello"), "hello");
});
