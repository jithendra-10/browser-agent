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
