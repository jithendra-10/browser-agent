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
});
