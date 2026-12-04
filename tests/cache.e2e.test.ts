import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { autoApprove } from "../src/agent/policy.js";
import { containsSecret, runVariables, SECRET_VARIABLES } from "../src/agent/variables.js";
import { actionKey, CacheStore } from "../src/cache/store.js";
import { runAblation } from "../src/evals/ablation.js";
import type { TaskRecord } from "../src/evals/metrics.js";
import { type EvalOptions, runEval } from "../src/evals/runner.js";
import { loadCatalog } from "../src/store/catalog.js";
import { DEFAULT_UI, type UiProfile } from "../src/store/ui.js";
import { buildSuite } from "../src/tasks/suite.js";
import { scriptedLLM } from "./support/scripted-llm.js";

// Real headless Chrome, real store, real Stagehand; only the model is scripted.
const run = process.env.SKIP_BROWSER_TESTS ? describe.skip : describe;

const seed = loadCatalog();
const suite = buildSuite(seed);
const secrets = SECRET_VARIABLES.map((n) => runVariables("x@example.test")[n]?.value ?? "");
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const common = {
  model: "scripted",
  effort: "low",
  maxTokens: 1000,
  fallbacks: false,
  approver: autoApprove,
  headless: true,
  outDir: null,
  llmFactory: (meter) => scriptedLLM(meter).llm,
} satisfies Partial<EvalOptions>;

const observeCalls = (r: TaskRecord) => r.llmCalls.filter((c) => c.purpose === "Observation").length;
const actSteps = (id: string) => suite.find((t) => t.id === id)?.steps.filter((s) => s.kind === "act").length ?? 0;

run("action cache end to end", () => {
  it("replays every action warm, serves no stale data on changed prices and stores no secret", async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "kc-ablation-"));
    dirs.push(cacheDir);
    const result = await runAblation({ ...common, seed, concurrency: 3, cacheDir });
    const [baseline, cold, warm, drift] = result.rows.map((r) => r.summary);
    if (!baseline || !cold || !warm || !drift) throw new Error("expected four rows");

    for (const s of [baseline, cold, warm, drift]) expect(s.succeeded, `${s.config}/${s.site}`).toBe(suite.length);

    // Baseline: one call per act step, two per extract step.
    const want = suite.reduce(
      (n, t) => n + t.steps.reduce((m, s) => m + (s.kind === "act" ? 1 : s.kind === "extract" ? 2 : 0), 0),
      0,
    );
    expect((baseline.llmCallsPerRun ?? 0) * suite.length).toBeCloseTo(want);
    expect(baseline.cache).toBeUndefined();
    // Cold: the model chose (almost) everything; a task may reuse a step another task just learned.
    expect(cold.llmCallsPerRun ?? 0).toBeLessThanOrEqual(baseline.llmCallsPerRun ?? 0);
    expect(cold.cache?.actionMisses).toBeGreaterThan(0);

    // Warm: every action replayed, and the model never chose an element.
    expect(warm.cache?.actionHitRate).toBe(1);
    expect(warm.cache?.actionStale).toBe(0);
    expect(warm.cache?.actionDiverged).toBe(0);
    expect(warm.llmCallsPerRun ?? 1).toBeLessThan((baseline.llmCallsPerRun ?? 0) / 10);
    // Every extract step but the order confirmations (a new order id and email each run) is answered
    // from the cache.
    for (const r of result.rows[2]?.records ?? [])
      for (const s of r.steps.filter((x) => x.kind === "extract"))
        expect(s.cache, `${r.taskId} step ${s.index}`).toBe(r.category === "checkout" ? "miss" : "hit");

    // Drift: the pages did not move, so every action still replays...
    expect(drift.cache?.actionHitRate).toBe(1);
    // ...but every extract step reads changed prices or stock, so every one goes back to the model.
    // (Its checkers use the changed data, so a stale answer would also have failed the task above.)
    for (const r of result.rows[3]?.records ?? [])
      for (const s of r.steps.filter((x) => x.kind === "extract"))
        expect(s.cache, `${r.taskId} step ${s.index}`).toBe("miss");

    // The cache file holds placeholders, never the card values.
    const file = readFileSync(join(cacheDir, result.ablationId, "cache.json"), "utf8");
    for (const s of secrets) expect(containsSecret(file, s), `secret ${s} in the cache`).toBe(false);
    expect(file).toContain("%cardNumber%");
  }, 600_000);

  it("still asks for approval before a replayed order and never asks the model on a warm run", async () => {
    const cache = CacheStore.memory();
    const tasks = suite.filter((t) => t.category === "checkout" || t.id === "price-001-sale-kettle");
    const opts: EvalOptions = { ...common, config: "cached", catalog: seed, tasks, cache, concurrency: 2 };
    await runEval(opts);
    const warm = await runEval(opts);
    for (const r of warm.records) {
      expect(r.success, r.taskId).toBe(true);
      expect(observeCalls(r), r.taskId).toBe(0);
      expect(r.cache?.actionHits, r.taskId).toBe(actSteps(r.taskId));
      if (r.category === "checkout") {
        const place = r.steps.find((s) => s.approval);
        expect(place?.cache).toBe("hit");
        expect(place?.approval).toEqual({ mode: "auto", approved: true });
      } else {
        expect(r.llmCalls).toEqual([]);
      }
    }
  }, 300_000);

  it("falls back to the model when a button is renamed, and ignores renamed classes and ids", async () => {
    const cache = CacheStore.memory();
    const task = suite.find((t) => t.id === "checkout-001-scale-uk");
    if (!task) throw new Error("missing task");
    const opts: EvalOptions = { ...common, config: "cached", catalog: seed, tasks: [task], cache, concurrency: 1 };
    await runEval(opts);

    const renamed: UiProfile = {
      name: "renamed",
      labels: { ...DEFAULT_UI.labels, addToCart: "Add to bag" },
      cls: Object.fromEntries(
        Object.entries(DEFAULT_UI.cls).map(([k, v]) => [k, `x-${v.replace(/ /g, " x-")}`]),
      ) as UiProfile["cls"],
      ids: Object.fromEntries(Object.entries(DEFAULT_UI.ids).map(([k, v]) => [k, `x-${v}`])) as UiProfile["ids"],
    };
    const [after] = (await runEval({ ...opts, ui: renamed })).records;
    expect(after?.success).toBe(true);
    const addStep = after?.steps.find((s) => s.instruction === "Add the product to the cart");
    expect(addStep?.cache).toBe("stale");
    expect(addStep?.llmCalls).toBe(1);
    // Every other action still replayed: classes and ids are not part of the fingerprint.
    expect(after?.cache?.actionHits).toBe(actSteps(task.id) - 1);
    expect(observeCalls(after as TaskRecord)).toBe(1);

    // The cache learned the renamed button as a second variant: both sites now replay.
    const key = actionKey("Add the product to the cart", "http://h/products/digital-scale");
    expect(cache.action(key)?.variants).toHaveLength(2);
    for (const ui of [renamed, DEFAULT_UI]) {
      const [again] = (await runEval({ ...opts, ui })).records;
      expect(again?.success, ui.name).toBe(true);
      expect(observeCalls(again as TaskRecord), ui.name).toBe(0);
    }
  }, 300_000);

  it("drops a replay that does something other than before", async () => {
    const cache = CacheStore.memory();
    const task = suite.find((t) => t.id === "promo-001-welcome10");
    if (!task) throw new Error("missing task");
    const opts: EvalOptions = { ...common, config: "cached", catalog: seed, tasks: [task], cache, concurrency: 1 };
    await runEval(opts);

    // Tamper with what the cache remembers, as if the site had changed behind the same-looking elements.
    const openCart = actionKey("Open the cart", "http://h/products/mug-set");
    const typeCode = actionKey("Type WELCOME10 into the promo code field", "http://h/cart");
    const opened = cache.action(openCart)?.variants[0];
    const typed = cache.action(typeCode)?.variants[0];
    if (!opened || !typed) throw new Error("cold run did not cache the steps");
    opened.pathAfter = "/somewhere-else"; // replay lands elsewhere -> diverged
    typed.navigates = true; // replay "should" have navigated -> replay failed, model asked

    const [r] = (await runEval(opts)).records;
    expect(r?.success).toBe(true);
    const step = (i: string) => r?.steps.find((s) => s.instruction === i);
    expect(step("Open the cart")?.cache).toBe("diverged");
    expect(step("Open the cart")?.llmCalls).toBe(0);
    expect(step("Type WELCOME10 into the promo code field")?.cache).toBe("replay_failed");
    expect(step("Type WELCOME10 into the promo code field")?.llmCalls).toBe(1);
    expect(r?.cache).toMatchObject({ actionDiverged: 1, actionReplayFailed: 1 });

    // The diverged variant is gone; the failed one was relearned as the model chose it.
    expect(cache.action(openCart)).toBeUndefined();
    expect(cache.action(typeCode)?.variants[0]?.navigates).toBe(false);
  }, 300_000);
});
