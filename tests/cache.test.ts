import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ClientLLM } from "@browserbasehq/stagehand";
import { afterAll, describe, expect, it } from "vitest";
import { withExtractMemo } from "../src/cache/extract-memo.js";
import { type Fingerprint, normText, pathShape, sameFingerprint } from "../src/cache/fingerprint.js";
import {
  type ActionVariant,
  actionKey,
  CacheStore,
  extractKey,
  MAX_VARIANTS,
  normElementIds,
  variantId,
} from "../src/cache/store.js";
import { summarize, type TaskRecord } from "../src/evals/metrics.js";
import { renderReport } from "../src/evals/report.js";
import { loadCatalog, product, variant } from "../src/store/catalog.js";
import { driftCatalog, PRICE_DRIFT_CENTS } from "../src/store/drift.js";
import { buildSuite } from "../src/tasks/suite.js";

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const fp = (over: Partial<Fingerprint> = {}): Fingerprint => ({
  tag: "button",
  type: "submit",
  role: "",
  text: "add to cart",
  label: "",
  ...over,
});

const variantFor = (selector: string, at: string, over: Partial<ActionVariant> = {}): ActionVariant => ({
  action: { selector, description: "button Add to cart", method: "click", arguments: [] },
  fingerprint: fp(),
  navigates: true,
  pathAfter: "/cart",
  learned: { calls: 1, tokens: 500, at },
  hits: 0,
  ...over,
});

describe("cache keys and fingerprints", () => {
  it("keys an action by instruction and page path, not by host or case", () => {
    const a = actionKey("Open the cart", "http://127.0.0.1:4100/products/mug-set");
    expect(actionKey("  open THE cart ", "http://127.0.0.1:59999/products/mug-set")).toBe(a);
    expect(actionKey("Open the cart", "http://127.0.0.1:4100/products/glass-dripper")).not.toBe(a);
    expect(actionKey("Open the cart", "http://127.0.0.1:4100/products/mug-set?x=1")).not.toBe(a);
  });

  it("normalizes run-specific numbers", () => {
    expect(normText("  Cart (3) ")).toBe("cart (#)");
    expect(pathShape("http://127.0.0.1:4100/orders/KC-1004")).toBe("/orders/kc-#");
    expect(normElementIds("[0-123] button: Pay\n[0-9] StaticText: $12.00")).toBe(
      "[#] button: Pay\n[#] StaticText: $12.00",
    );
  });

  it("compares every fingerprint field", () => {
    expect(sameFingerprint(fp(), fp())).toBe(true);
    expect(sameFingerprint(fp(), fp({ text: "add to bag" }))).toBe(false);
    expect(sameFingerprint(fp(), fp({ tag: "a" }))).toBe(false);
  });

  it("gives the same extract key to the same page whatever Chrome numbered its nodes", () => {
    const k = (tree: string) => extractKey({ purpose: "Extraction", model: "m", effort: "low", request: { tree } });
    expect(k("[0-11] StaticText: $49.00")).toBe(k("[0-87] StaticText: $49.00"));
    expect(k("[0-11] StaticText: $49.00")).not.toBe(k("[0-11] StaticText: $50.00"));
  });
});

describe("cache store", () => {
  it("stages until commit, then saves atomically and reloads", () => {
    const dir = mkdtempSync(join(tmpdir(), "kc-cache-"));
    dirs.push(dir);
    const store = CacheStore.open(dir);
    const key = actionKey("Add the product to the cart", "http://h/products/x");
    const session = store.session();
    session.stageAction(
      key,
      "Add the product to the cart",
      "http://h/products/x",
      variantFor("xpath=/a", "2026-01-01"),
    );
    expect(store.action(key)).toBeUndefined();
    session.commit();
    expect(store.action(key)?.variants).toHaveLength(1);

    const again = CacheStore.open(dir);
    expect(again.action(key)?.path).toBe("/products/x");
    expect(again.counts()).toEqual({ actions: 1, variants: 1, extracts: 0 });
    expect(CacheStore.open(dir, { fresh: true }).counts().actions).toBe(0);
  });

  it("records hits, keeps a few variants per step and drops a bad one", () => {
    const store = CacheStore.memory();
    const key = "k";
    for (let i = 0; i < MAX_VARIANTS + 2; i++) {
      const s = store.session();
      s.stageAction(key, "x", "http://h/cart", variantFor(`xpath=/v${i}`, `2026-01-0${i + 1}`));
      s.commit();
    }
    const entry = store.action(key);
    expect(entry?.variants).toHaveLength(MAX_VARIANTS);
    // The newest are kept.
    expect(entry?.variants[0]?.action.selector).toBe(`xpath=/v${MAX_VARIANTS + 1}`);

    const s = store.session();
    const v = entry?.variants[1] as ActionVariant;
    s.actionHit(key, v);
    expect(s.stats).toMatchObject({ actionHits: 1, callsAvoided: 1, tokensAvoided: 500 });
    s.commit();
    expect(v.hits).toBe(1);

    s.dropVariant(key, v);
    expect(store.action(key)?.variants.map((x) => x.action.selector)).not.toContain(v.action.selector);
    for (const left of store.action(key)?.variants ?? []) store.dropVariant(key, variantId(left));
    expect(store.action(key)).toBeUndefined();
  });
});

describe("extraction memo", () => {
  type Req = Parameters<ClientLLM["generate"]>[0];
  const req = (purpose: string, page: string) =>
    ({
      messages: [{ role: "user", content: { type: "text", text: `Instruction: price\nDOM: ${page}` } }],
      responseFormat: { type: "json_schema", name: purpose, schema: {} },
    }) as unknown as Req;
  const model = () => {
    let calls = 0;
    const llm = {
      generate: async () => {
        calls++;
        return {
          role: "assistant",
          content: [{ type: "text", text: '{"price":49}' }],
          usage: { inputTokens: 900, outputTokens: 10, totalTokens: 910 },
          structuredContent: { price: 49 },
        };
      },
    } as unknown as ClientLLM;
    return { llm, calls: () => calls };
  };

  it("answers a repeated extraction from the cache once the first task committed", async () => {
    const store = CacheStore.memory();
    const m = model();
    const first = store.session();
    await withExtractMemo(m.llm, first, { model: "m", effort: "low" }).generate(req("Extraction", "[0-1] $49.00"));
    expect(first.stats.extractMisses).toBe(1);
    first.commit();

    const second = store.session();
    const memo = withExtractMemo(m.llm, second, { model: "m", effort: "low" });
    const res = await memo.generate(req("Extraction", "[0-77] $49.00"));
    expect(m.calls()).toBe(1);
    expect((res as unknown as { structuredContent: unknown }).structuredContent).toEqual({ price: 49 });
    expect(second.stats).toMatchObject({ extractHits: 1, callsAvoided: 1, tokensAvoided: 910 });

    // A changed page is a new question.
    await memo.generate(req("Extraction", "[0-77] $50.00"));
    expect(m.calls()).toBe(2);
    // Another model or effort never shares answers.
    await withExtractMemo(m.llm, store.session(), { model: "other", effort: "low" }).generate(
      req("Extraction", "[0-1] $49.00"),
    );
    expect(m.calls()).toBe(3);
  });

  it("never memoizes observe requests", async () => {
    const m = model();
    const s = CacheStore.memory().session();
    const memo = withExtractMemo(m.llm, s, { model: "m", effort: "low" });
    await memo.generate(req("Observation", "x"));
    await memo.generate(req("Observation", "x"));
    expect(m.calls()).toBe(2);
    expect(s.stats.extractMisses).toBe(0);
  });

  it("does not keep answers from a task that never committed", async () => {
    const store = CacheStore.memory();
    const m = model();
    await withExtractMemo(m.llm, store.session(), { model: "m", effort: "low" }).generate(req("Extraction", "p"));
    expect(store.counts().extracts).toBe(0);
  });
});

describe("drifted store data", () => {
  const seed = loadCatalog();
  const drift = driftCatalog(seed);

  it("raises every price and leaves the seed alone", () => {
    for (const p of drift.products) {
      const before = product(seed, p.slug);
      expect(p.priceCents).toBe(before.priceCents + PRICE_DRIFT_CENTS);
      if (before.compareAtCents) expect(p.compareAtCents).toBe(before.compareAtCents + PRICE_DRIFT_CENTS);
    }
    expect(product(seed, "gooseneck-kettle").priceCents).toBe(4900);
  });

  it("changes stock the tasks read and keeps in stock what they buy", () => {
    expect(variant(product(drift, "gooseneck-kettle"), "Copper").stock).not.toBe(
      variant(product(seed, "gooseneck-kettle"), "Copper").stock,
    );
    for (const [slug, v] of [
      ["mug-set", "Slate"],
      ["linen-apron", "L"],
      ["digital-scale", "Default"],
    ] as const)
      expect(variant(product(drift, slug), v).stock, `${slug} ${v}`).toBeGreaterThan(1);
  });

  it("builds the same steps, so cached actions apply", () => {
    const steps = (c: typeof seed) =>
      buildSuite(c).map((t) => JSON.stringify(t.steps.map((s) => ({ ...s, schema: 0 }))));
    expect(steps(drift)).toEqual(steps(seed));
  });
});

describe("cache in reports", () => {
  it("sums cache stats and rates across tasks", () => {
    const base: Omit<TaskRecord, "taskId"> = {
      runId: "r",
      config: "cached",
      category: "price",
      model: "m",
      effort: "low",
      success: true,
      agentStatus: "completed",
      problems: [],
      extracted: {},
      steps: [],
      llmCalls: [],
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, thinking: 0, total: 0 },
      costUsd: 0,
      wallMs: 1,
      approvals: 0,
      startedAt: "",
    };
    const stats = (hits: number, misses: number) => ({
      actionHits: hits,
      actionMisses: misses,
      actionStale: 0,
      actionReplayFailed: 0,
      actionDiverged: 0,
      extractHits: hits,
      extractMisses: misses,
      callsAvoided: hits * 2,
      tokensAvoided: hits * 100,
    });
    const records: TaskRecord[] = [
      { ...base, taskId: "a", cache: stats(3, 1) },
      { ...base, taskId: "b", cache: stats(1, 3) },
    ];
    const s = summarize(records);
    expect(s.cache).toMatchObject({
      actionHits: 4,
      actionMisses: 4,
      actionHitRate: 0.5,
      extractHitRate: 0.5,
      callsAvoided: 8,
    });
    expect(s.site).toBe("seed");
    expect(renderReport(s, records)).toContain("## Cache");
    expect(summarize([{ ...base, taskId: "c" }]).cache).toBeUndefined();
  });
});

describe("cache file", () => {
  it("is readable JSON with a version", () => {
    const dir = mkdtempSync(join(tmpdir(), "kc-cache-"));
    dirs.push(dir);
    const store = CacheStore.open(dir);
    store.save();
    expect(JSON.parse(readFileSync(join(dir, "cache.json"), "utf8"))).toMatchObject({ version: 1 });
  });
});
