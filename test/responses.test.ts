import assert from "node:assert/strict";
import { test } from "node:test";
import { extractOutputText } from "../src/model/responses.ts";

test("extractOutputText returns the first output_text", () => {
  assert.equal(
    extractOutputText({
      output: [
        {
          type: "message",
          content: [{ type: "output_text", text: "hello" }],
        },
      ],
    }),
    "hello",
  );
});

test("extractOutputText ignores non-message items", () => {
  assert.equal(
    extractOutputText({
      output: [
        {
          type: "reasoning",
          content: [{ type: "output_text", text: "no" }],
        },
      ],
    }),
    null,
  );
});

test("extractOutputText returns null when there is no output", () => {
  assert.equal(extractOutputText({}), null);
});
