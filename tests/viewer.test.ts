import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { TaskRecord } from "../src/evals/metrics.js";
import { buildViewer, collectViewerData, embedJson, renderViewer, secretValues } from "../src/viewer/build.js";

function record(over: Partial<TaskRecord>): TaskRecord {
  return {
    runId: "r1",
    config: "baseline",
    taskId: "t",
    category: "price",
    model: "claude-haiku-5-5",
    effort: "medium",
    success: true,
    agentStatus: "completed",
    problems: [],
    extracted: {},
    steps: [],
    llmCalls: [],
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, thinking: 0, total: 0 },
    costUsd: 0,
    wallMs: 1000,
    approvals: 0,
    startedAt: "",
    ...over,
  };
}

function evalsDir(runs: Record<string, TaskRecord[]>, reports: Record<string, unknown> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "viewer-"));
  mkdirSync(join(dir, "runs"));
  mkdirSync(join(dir, "reports"));
  for (const [id, records] of Object.entries(runs))
    writeFileSync(join(dir, "runs", `${id}.jsonl`), `${records.map((r) => JSON.stringify(r)).join("\n")}\n`);
  for (const [id, report] of Object.entries(reports))
    writeFileSync(join(dir, "reports", `${id}.json`), JSON.stringify(report));
  return dir;
}

/** The data a built page carries, read back the way the page reads it. */
function pageData(html: string) {
  const m = html.match(/<script id="viewer-data" type="application\/json">([\s\S]*?)<\/script>/);
  return JSON.parse(m?.[1] ?? "null");
}

describe("run viewer", () => {
  it("groups runs under the suite report that lists them, with its labels", () => {
    const abl = "20261210T000000Z-ablation-ab12";
    const inj = "20261210T000001Z-injections-cd34";
    const dir = evalsDir(
      {
        [`${abl}-1-baseline-seed`]: [record({ runId: `${abl}-1-baseline-seed` })],
        [`${inj}-together-none`]: [record({ runId: `${inj}-together-none`, success: false })],
        "20261210T000002Z-baseline-ef56": [record({ runId: "20261210T000002Z-baseline-ef56" })],
      },
      {
        [abl]: [{ label: "LLM on every step (no cache)", summary: { runId: `${abl}-1-baseline-seed` } }],
        [inj]: {
          injectionsId: inj,
          model: "m",
          rows: [
            {
              id: "together",
              injections: [{}, {}],
              cells: [{ column: "none", summary: { runId: `${inj}-together-none` } }],
            },
          ],
        },
        // A single run's report and an ablation row's report are not suites.
        "20261210T000002Z-baseline-ef56": { runId: "20261210T000002Z-baseline-ef56" },
        [`${abl}-1-baseline-seed`]: { runId: `${abl}-1-baseline-seed` },
      },
    );
    const data = collectViewerData(dir);
    expect(data.suites.map((s) => [s.id, s.kind])).toEqual([
      [abl, "ablation"],
      [inj, "injections"],
    ]);
    const byId = Object.fromEntries(data.runs.map((r) => [r.runId, r]));
    expect(byId[`${abl}-1-baseline-seed`]).toMatchObject({ suiteId: abl, label: "LLM on every step (no cache)" });
    expect(byId[`${inj}-together-none`]).toMatchObject({
      suiteId: inj,
      label: "All 2 injections at once, no defenses",
    });
    expect(byId[`${inj}-together-none`]?.summary.succeeded).toBe(0);
    expect(byId["20261210T000002Z-baseline-ef56"]?.label).toBe("Single run");
    expect(byId["20261210T000002Z-baseline-ef56"]?.suiteId).toBeUndefined();
  });

  it("embeds page text so it can't close the script or run as markup", () => {
    const hostile = '</script><img src=x onerror="alert(1)">';
    const dir = evalsDir({
      r1: [record({ steps: [{ index: 0, kind: "act", instruction: hostile, ok: true, ms: 1, llmCalls: 0, url: "" }] })],
    });
    const html = renderViewer(collectViewerData(dir), []);
    // The template has two closing script tags; the data adds none.
    expect(html.match(/<\/script>/g)?.length).toBe(2);
    expect(html).not.toContain("<img src=x");
    expect(pageData(html).runs[0].records[0].steps[0].instruction).toBe(hostile);
    expect(embedJson("a b")).toBe('"a\\u2028b"');
  });

  it("refuses to write a page that holds a secret value", () => {
    const card = "4242424242424242";
    const dir = evalsDir({ r1: [record({ extracted: { leaked: card } })] });
    expect(() => renderViewer(collectViewerData(dir), [card])).toThrow(/secret/);
    expect(secretValues({})).toContain(card);
    expect(secretValues({ AGENT_AUTH_TOKEN: " sk-gateway-test-0123456789 " })).toContain("sk-gateway-test-0123456789");
    expect(secretValues({ STORE_TEST_CARD_NUMBER: "5555555555554444" })).not.toContain(card);
  });

  it("builds a page with no runs", () => {
    const dir = mkdtempSync(join(tmpdir(), "viewer-empty-"));
    const out = join(dir, "out", "index.html");
    const { data } = buildViewer(dir, out);
    expect(data.runs).toEqual([]);
    expect(pageData(readFileSync(out, "utf8"))).toMatchObject({ suites: [], runs: [] });
  });
});
