import { describe, expect, it } from "vitest";
import { percentile, summarize, type TaskRecord } from "../src/evals/metrics.js";
import { renderReport } from "../src/evals/report.js";

function record(over: Partial<TaskRecord>): TaskRecord {
  return {
    runId: "r1",
    config: "baseline",
    taskId: "t",
    category: "price",
    model: "claude-opus-5-5",
    effort: "medium",
    success: true,
    agentStatus: "completed",
    problems: [],
    extracted: {},
    steps: [],
    llmCalls: [],
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, thinking: 0, total: 0 },
    costUsd: 0,
    wallMs: 0,
    approvals: 0,
    startedAt: "",
    ...over,
  };
}

describe("metrics", () => {
  it("reports what a gateway billed only when every task has it", () => {
    const call = {
      purpose: "Observation",
      model: "m",
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      thinking: 0,
      ms: 1,
      stopReason: "end_turn",
      costUsd: 0,
    };
    const billed = summarize([
      record({ taskId: "a", llmCalls: [{ ...call, billedInr: 0.25 }], billedInr: 0.25 }),
      record({ taskId: "b", llmCalls: [{ ...call, billedInr: 0.75 }], billedInr: 0.75 }),
    ]);
    expect(billed.billedInr).toEqual({ perRun: 0.5, total: 1 });
    expect(renderReport(billed, [])).toContain("Billed by the gateway: ₹0.5000 per run, ₹1.0000 in all.");
    // One call the gateway gave no amount for: no total at all, rather than a short one.
    const mixed = summarize([
      record({ taskId: "a", llmCalls: [{ ...call, billedInr: 0.25 }], billedInr: 0.25 }),
      record({ taskId: "b", llmCalls: [call] }),
    ]);
    expect(mixed.billedInr).toBeUndefined();
    expect(renderReport(mixed, [])).not.toContain("Billed by the gateway");
  });

  it("uses nearest-rank percentiles", () => {
    expect(percentile([], 50)).toBeNull();
    expect(percentile([5], 50)).toBe(5);
    expect(percentile([4, 1, 3, 2], 50)).toBe(2);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
  });

  it("summarizes success, tokens, cost and failure kinds", () => {
    const s = summarize([
      record({
        taskId: "a",
        tokens: { input: 100, output: 10, cacheRead: 0, cacheWrite: 0, thinking: 0, total: 110 },
        costUsd: 0.01,
        wallMs: 1000,
      }),
      record({
        taskId: "b",
        category: "checkout",
        success: false,
        agentStatus: "failed",
        failure: { stepIndex: 3, kind: "no_element", message: "x" },
        tokens: { input: 300, output: 30, cacheRead: 0, cacheWrite: 0, thinking: 0, total: 330 },
        costUsd: 0.03,
        wallMs: 3000,
      }),
      record({ taskId: "c", success: false, problems: ["price wrong"], costUsd: 0.02, wallMs: 2000 }),
    ]);
    expect(s).toMatchObject({
      tasks: 3,
      succeeded: 1,
      tokensPerRun: 440 / 3,
      p50LatencyMs: 2000,
      byCategory: { price: { tasks: 2, succeeded: 1 }, checkout: { tasks: 1, succeeded: 0 } },
      failureKinds: { no_element: 1, wrong_answer: 1 },
    });
    expect(s.costPerRunUsd).toBeCloseTo(0.02);
  });

  it("reports cost as unknown when any call had no price", () => {
    const s = summarize([record({ costUsd: 0.01 }), record({ costUsd: null })]);
    expect(s.costPerRunUsd).toBeNull();
    expect(renderReport(s, [])).toContain("n/a (no price for a model used)");
  });

  it("sums self-heal repairs and lists each one", () => {
    const healed = record({
      ui: "default+split-checkout",
      heal: { overlaysDismissed: 1, clicksRetried: 0, bridges: 1, failed: 0 },
      steps: [
        {
          index: 5,
          kind: "act",
          instruction: "Type %fullName% into the full name field",
          ok: true,
          ms: 1,
          llmCalls: 2,
          url: "http://x/checkout",
          heal: [{ kind: "bridged", ok: true, detail: '"button Continue" -> /checkout/address' }],
        },
      ],
    });
    const s = summarize([
      healed,
      record({ ui: "default+split-checkout", heal: { overlaysDismissed: 1, clicksRetried: 0, bridges: 0, failed: 0 } }),
    ]);
    expect(s.ui).toBe("default+split-checkout");
    expect(s.heal).toEqual({ overlaysDismissed: 2, clicksRetried: 0, bridges: 1, failed: 0 });
    const md = renderReport(s, [healed]);
    expect(md).toContain("| 2 | 0 | 1 | 0 |");
    expect(md).toContain('| bridged | yes | "button Continue" -> /checkout/address |');
    expect(summarize([record({})]).heal).toBeUndefined();
  });
});

describe("billed amounts", () => {
  it("counts a task with no model calls as billed nothing, in a run that went through a billing gateway", () => {
    const call = {
      purpose: "Observation",
      model: "m",
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      thinking: 0,
      ms: 1,
      stopReason: "end_turn",
      costUsd: 0,
    };
    const s = summarize([
      record({ taskId: "a", llmCalls: [{ ...call, billedInr: 0.3 }], billedInr: 0.3 }),
      // Saved before a cached task was given an amount of its own: read as 0 from its (no) calls.
      record({ taskId: "b", llmCalls: [] }),
    ]);
    expect(s.billedInr).toEqual({ perRun: 0.15, total: 0.3 });
    // No call in the run says what it was billed: not a gateway run, so no amount at all.
    expect(summarize([record({ taskId: "a", llmCalls: [call] }), record({ taskId: "b" })]).billedInr).toBeUndefined();
    expect(summarize([record({ taskId: "b" })]).billedInr).toBeUndefined();
  });
});
