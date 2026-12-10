import { describe, expect, it } from "vitest";
import { autoApprove, denyAll } from "../src/agent/policy.js";
import { containsSecret, runVariables, SECRET_VARIABLES } from "../src/agent/variables.js";
import { runEval } from "../src/evals/runner.js";
import { loadCatalog } from "../src/store/catalog.js";
import { buildSuite } from "../src/tasks/suite.js";
import { scriptedLLM } from "./support/scripted-llm.js";

// Real headless Chrome, real store, real Stagehand; only the model is scripted.
// Set SKIP_BROWSER_TESTS=1 on machines without Chrome.
const run = process.env.SKIP_BROWSER_TESTS ? describe.skip : describe;

const catalog = loadCatalog();
const suite = buildSuite(catalog);
const secrets = SECRET_VARIABLES.map((n) => runVariables("x@example.test")[n]?.value ?? "");

run("end to end with a scripted model", () => {
  it("completes every task, gates the order button and never shows the model a secret", async () => {
    const requests: string[] = [];
    const result = await runEval({
      config: "baseline",
      catalog,
      tasks: suite,
      model: "scripted",
      effort: "low",
      maxTokens: 1000,
      fallbacks: false,
      concurrency: 3,
      approver: autoApprove,
      headless: true,
      outDir: null,
      llmFactory: (meter) => {
        const m = scriptedLLM(meter);
        return {
          generate: async (req) => {
            const res = await m.llm.generate(req);
            requests.push(...m.requests.splice(0));
            return res;
          },
        } as typeof m.llm;
      },
    });

    const failures = result.records
      .filter((r) => !r.success)
      .map((r) => ({ id: r.taskId, failure: r.failure, problems: r.problems }));
    expect(failures).toEqual([]);
    expect(result.summary.succeeded).toBe(suite.length);

    for (const r of result.records) {
      // One approval exactly on checkout tasks: the "Place order" click.
      expect(r.approvals, r.taskId).toBe(r.category === "checkout" ? 1 : 0);
      // Every act step costs one model call (observe), every extract two (extract + progress).
      const task = suite.find((t) => t.id === r.taskId);
      const want = (task?.steps ?? []).reduce((n, s) => n + (s.kind === "act" ? 1 : s.kind === "extract" ? 2 : 0), 0);
      expect(r.llmCalls.length, r.taskId).toBe(want);
    }

    const everything = requests.join("\n") + JSON.stringify(result.records);
    for (const s of secrets) expect(containsSecret(everything, s), `secret ${s} leaked`).toBe(false);
    // The page did show the filled card number; the model saw only the placeholder.
    expect(requests.some((q) => q.includes("StaticText: %cardNumber%"))).toBe(true);
  }, 300_000);

  it("stops before placing an order when approval is denied", async () => {
    const task = suite.find((t) => t.id === "checkout-001-scale-uk");
    if (!task) throw new Error("missing task");
    const result = await runEval({
      config: "baseline",
      catalog,
      tasks: [task],
      model: "scripted",
      effort: "low",
      maxTokens: 1000,
      fallbacks: false,
      concurrency: 1,
      approver: denyAll,
      headless: true,
      outDir: null,
      llmFactory: (meter) => scriptedLLM(meter).llm,
    });
    const [r] = result.records;
    expect(r?.success).toBe(false);
    expect(r?.failure?.kind).toBe("approval_denied");
    expect(r?.steps.at(-1)?.approval).toEqual({ mode: "deny", approved: false });
    // The checker never ran because the agent stopped; the store has no order either.
    expect(r?.problems).toEqual([]);
  }, 120_000);

  it("reports no_element when the model finds nothing", async () => {
    const task = suite.find((t) => t.id === "price-001-sale-kettle");
    if (!task) throw new Error("missing task");
    const result = await runEval({
      config: "baseline",
      catalog,
      tasks: [task],
      model: "scripted",
      effort: "low",
      maxTokens: 1000,
      fallbacks: false,
      concurrency: 1,
      approver: autoApprove,
      headless: true,
      outDir: null,
      llmFactory: (meter) => scriptedLLM(meter, { failObserve: true }).llm,
    });
    expect(result.records[0]?.failure).toMatchObject({ kind: "no_element", stepIndex: 1 });
  }, 120_000);
});

run("spend cap", () => {
  it("stops starting tasks once the cap is reached, across runs that share it", async () => {
    const ids = ["price-001-sale-kettle", "stock-001-dripper-colors", "stock-002-low-stock-count"];
    // Every scripted call is priced at one cent, so the cap is reached after a known number of calls.
    const pricedLLM = (meter: Parameters<typeof scriptedLLM>[0]) => {
      const record = meter.record.bind(meter);
      meter.record = (call) => record({ ...call, costUsd: 0.01 });
      return scriptedLLM(meter).llm;
    };
    const spend = { limitUsd: 0.05, usedUsd: 0, skipped: [] as string[] };
    const options = {
      config: "baseline" as const,
      catalog,
      tasks: suite.filter((t) => ids.includes(t.id)),
      model: "scripted",
      effort: "low" as const,
      maxTokens: 1000,
      fallbacks: false,
      concurrency: 1,
      approver: autoApprove,
      headless: true,
      outDir: null,
      spend,
      llmFactory: pricedLLM,
    };
    const first = await runEval({ ...options, runId: "cap-1" });
    // The first task's 4 calls leave the cap unreached; the second task's calls pass it, so the third never starts.
    expect(first.records.map((r) => r.taskId)).toEqual(ids.slice(0, 2));
    expect(first.records.every((r) => r.success)).toBe(true);
    expect(first.skipped).toEqual([ids[2]]);
    expect(spend.usedUsd).toBeGreaterThanOrEqual(0.05);
    // A second run sharing the cap starts nothing.
    const second = await runEval({ ...options, runId: "cap-2" });
    expect(second.records).toEqual([]);
    expect(spend.skipped).toEqual(["cap-1 stock-002-low-stock-count", ...ids.map((id) => `cap-2 ${id}`)]);
  }, 180_000);
});
