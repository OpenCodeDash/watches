import assert from "node:assert/strict";
import { test } from "node:test";
import { PageStateExtractor, toState } from "../src/check/extract.ts";
import type {
  StructuredRequest,
  StructuredResult,
} from "../src/model/responses.ts";
import type { PageEvidence } from "../src/types.ts";

class FakeClient {
  readonly requests: StructuredRequest[] = [];
  private index = 0;

  constructor(
    private readonly responses: Array<StructuredResult<unknown> | Error>,
  ) {}

  async structured<T>(request: StructuredRequest): Promise<StructuredResult<T>> {
    this.requests.push(request);
    const next = this.responses[Math.min(this.index, this.responses.length - 1)];
    this.index += 1;
    if (next instanceof Error) throw next;
    return next as StructuredResult<T>;
  }
}

const evidence: PageEvidence = {
  url: "https://example.com",
  title: "Thing",
  jsonLd: "{}",
  text: "In stock",
  contentHash: "hash",
};

function extractor(client: FakeClient): PageStateExtractor {
  return new PageStateExtractor(client, {
    minConfidence: 0.5,
    inputCostPer1k: 0.01,
    outputCostPer1k: 0.02,
  });
}

test("toState normalizes values and clamps confidence", () => {
  const state = toState({
    available: true,
    price: 12.5,
    originalPrice: "nope",
    currency: " NZD ",
    status: "in_stock",
    title: "Thing",
    note: "",
    confidence: 1.5,
    variants: [{ name: "black", available: true, price: 12.5 }],
  });
  assert.equal(state.available, true);
  assert.equal(state.price, 12.5);
  assert.equal(state.originalPrice, null);
  assert.equal(state.currency, "NZD");
  assert.equal(state.note, null);
  assert.equal(state.confidence, 1);
  assert.equal(state.variants.length, 1);
});

test("extracts a state and computes cost", async () => {
  const client = new FakeClient([
    {
      data: {
        available: true,
        price: 12.5,
        originalPrice: 20,
        currency: "NZD",
        status: "in_stock",
        title: "Thing",
        note: null,
        confidence: 0.9,
        variants: [],
      },
      usage: { input_tokens: 100, output_tokens: 20 },
    },
  ]);
  const result = await extractor(client).extract({
    instruction: "Is it in stock?",
    evidence,
    model: "m",
  });
  assert.equal(result.state.available, true);
  assert.equal(result.state.confidence, 0.9);
  assert.ok(Math.abs((result.usage.costUsd ?? 0) - 0.0014) < 1e-9);
  assert.match(
    (client.requests[0]!.input[0] as { content: Array<{ text: string }> })
      .content[0]!.text,
    /<page>/,
  );
});

test("retries once after a failed call", async () => {
  const client = new FakeClient([
    new Error("bad json"),
    {
      data: { available: false, confidence: 0.8 },
      usage: { input_tokens: 1, output_tokens: 1 },
    },
  ]);
  const result = await extractor(client).extract({
    instruction: "in stock?",
    evidence,
    model: "m",
  });
  assert.equal(result.state.available, false);
  assert.equal(client.requests.length, 2);
});

test("low confidence is reported as low confidence", async () => {
  const client = new FakeClient([
    { data: { available: true, confidence: 0.2 }, usage: {} },
  ]);
  const extractorInstance = extractor(client);
  const result = await extractorInstance.extract({
    instruction: "in stock?",
    evidence,
    model: "m",
  });
  assert.equal(extractorInstance.isConfident(result.state), false);
});

test("max input tokens rejects oversized evidence", async () => {
  const client = new FakeClient([{ data: {}, usage: {} }]);
  await assert.rejects(
    () =>
      extractor(client).extract({
        instruction: "in stock?",
        evidence: { ...evidence, text: "x".repeat(4_000) },
        model: "m",
        maxInputTokens: 100,
      }),
    /over the watch cap/,
  );
});
