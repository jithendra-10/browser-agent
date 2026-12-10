/**
 * USD per million tokens, Anthropic first-party API. Source: the claude-api reference,
 * cached 2026-11-03. Check https://platform.claude.com/docs/en/about-claude/pricing before
 * quoting a $/run figure. Cache writes are billed at 1.25x input (5-minute TTL).
 */
export interface ModelPrice {
  input: number;
  output: number;
  cacheRead: number;
}

export const PRICES: Record<string, ModelPrice> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01 },
  // Server-side fallback targets: a refused request can be served by one of these.
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5 },
};

const CACHE_WRITE_MULTIPLIER = 1.25;

export interface TokenCounts {
  /** Uncached input tokens (the API's `input_tokens`). */
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/**
 * The price-table id for a model id as a gateway may report it: "anthropic/claude-haiku-5.5"
 * and "claude-haiku-5.5" are both "claude-haiku-5-5".
 */
export function priceId(model: string): string {
  return model.replace(/^anthropic\//, "").replace(/(\d+)\.(\d+)/g, "$1-$2");
}

/** Cost in USD at Anthropic's list prices, or null when the model has no price entry (reported, never guessed). */
export function costUsd(model: string, t: TokenCounts): number | null {
  const p = PRICES[priceId(model)];
  if (!p) return null;
  return (
    (t.input * p.input +
      t.cacheWrite * p.input * CACHE_WRITE_MULTIPLIER +
      t.cacheRead * p.cacheRead +
      t.output * p.output) /
    1_000_000
  );
}
