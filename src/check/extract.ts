import { evidencePrompt } from "./evidence.ts";
import {
  type StructuredRequest,
  type StructuredResult,
} from "../model/responses.ts";
import {
  DEFAULT_STATE_SCHEMA,
  type ExtractResult,
  type PageEvidence,
  type WatchState,
  type WatchVariant,
} from "../types.ts";

export interface StructuredClient {
  structured<T>(request: StructuredRequest): Promise<StructuredResult<T>>;
}

export interface ExtractorOptions {
  minConfidence: number;
  inputCostPer1k: number;
  outputCostPer1k: number;
}

interface RawState {
  available?: unknown;
  price?: unknown;
  originalPrice?: unknown;
  currency?: unknown;
  status?: unknown;
  title?: unknown;
  note?: unknown;
  confidence?: unknown;
  variants?: unknown;
}

function asBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function clamp01(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function variants(value: unknown): WatchVariant[] {
  if (!Array.isArray(value)) return [];
  const out: WatchVariant[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    const name = asString(item.name);
    if (!name) continue;
    out.push({
      name,
      available: asBoolean(item.available),
      price: asNumber(item.price),
    });
  }
  return out;
}

export function toState(raw: RawState): WatchState {
  return {
    available: asBoolean(raw.available),
    price: asNumber(raw.price),
    originalPrice: asNumber(raw.originalPrice),
    currency: asString(raw.currency),
    status: asString(raw.status),
    title: asString(raw.title),
    note: asString(raw.note),
    confidence: clamp01(raw.confidence),
    variants: variants(raw.variants),
  };
}

function estimatedTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export class PageStateExtractor {
  constructor(
    private readonly client: StructuredClient,
    private readonly options: ExtractorOptions,
  ) {}

  async extract(input: {
    instruction: string;
    evidence: PageEvidence;
    schema?: Record<string, unknown>;
    model: string;
    maxInputTokens?: number;
  }): Promise<ExtractResult> {
    const prompt = evidencePrompt(input.evidence, input.instruction);
    if (
      input.maxInputTokens !== undefined &&
      estimatedTokens(prompt) > input.maxInputTokens
    ) {
      throw new Error(
        `evidence is ~${estimatedTokens(prompt)} tokens, over the watch cap of ${input.maxInputTokens}`,
      );
    }

    const request: StructuredRequest = {
      model: input.model,
      name: "watch_state",
      schema: input.schema ?? DEFAULT_STATE_SCHEMA,
      maxOutputTokens: 800,
      input: [
        {
          role: "user",
          content: [{ type: "input_text", text: prompt }],
        },
      ],
    };

    let result: StructuredResult<RawState>;
    try {
      result = await this.client.structured<RawState>(request);
    } catch (first) {
      try {
        result = await this.client.structured<RawState>(request);
      } catch {
        throw first;
      }
    }

    const usage = result.usage ?? {};
    const inputTokens =
      typeof usage.input_tokens === "number" ? usage.input_tokens : null;
    const outputTokens =
      typeof usage.output_tokens === "number" ? usage.output_tokens : null;

    const priced =
      this.options.inputCostPer1k > 0 || this.options.outputCostPer1k > 0;
    const costUsd = priced
      ? ((inputTokens ?? 0) / 1000) * this.options.inputCostPer1k +
        ((outputTokens ?? 0) / 1000) * this.options.outputCostPer1k
      : null;

    return {
      state: toState(result.data),
      usage: { inputTokens, outputTokens, costUsd },
    };
  }

  /** A low-confidence or null-availability result is an unknown, not a "no". */
  isConfident(state: WatchState): boolean {
    return state.confidence >= this.options.minConfidence;
  }
}
