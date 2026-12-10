import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CacheStore } from "../cache/store.js";
import type { Catalog } from "../store/catalog.js";
import { driftCatalog } from "../store/drift.js";
import { buildSuite } from "../tasks/suite.js";
import type { Summary, TaskRecord } from "./metrics.js";
import { type EvalOptions, runEval } from "./runner.js";

/**
 * Ablation table v1: the same tasks four ways, in this order (each row needs the one before):
 *   1. baseline: the model on every step, no cache
 *   2. cached, cold: the cache starts empty and learns from this run
 *   3. cached, warm: same store, the cache from row 2
 *   4. cached, warm, data drift: prices and stock changed (src/store/drift.ts), same pages
 * Rows 2-4 share a cache of their own (`<cacheDir>/<ablation id>/`), so the main cache is untouched.
 */

export interface AblationOptions
  extends Omit<EvalOptions, "config" | "catalog" | "tasks" | "site" | "cache" | "runId" | "outDir"> {
  seed: Catalog;
  /** Run only these task ids (default: the whole suite). */
  taskIds?: string[];
  /** Root for runs/ and reports/. Null writes nothing (tests). */
  outDir: string | null;
  /** Where the ablation's cache goes. Null keeps it in memory. */
  cacheDir: string | null;
}

export interface AblationRow {
  label: string;
  config: string;
  cacheAtStart: "none" | "empty" | "warm";
  site: string;
  summary: Summary;
  /** Per task; left out of the JSON report (the run files have them). */
  records: TaskRecord[];
  runFile?: string;
}

export interface AblationResult {
  ablationId: string;
  rows: AblationRow[];
  reportFile?: string;
}

export async function runAblation(opts: AblationOptions): Promise<AblationResult> {
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");
  const ablationId = `${stamp}-ablation-${randomBytes(2).toString("hex")}`;
  const drift = driftCatalog(opts.seed);
  const pickTasks = (catalog: Catalog) => {
    const all = buildSuite(catalog);
    return opts.taskIds?.length ? all.filter((t) => opts.taskIds?.includes(t.id)) : all;
  };
  const cache = opts.cacheDir ? CacheStore.open(join(opts.cacheDir, ablationId), { fresh: true }) : CacheStore.memory();
  const { seed: _seed, taskIds: _ids, cacheDir: _dir, ...common } = opts;

  const plan = [
    { n: 1, label: "LLM on every step (no cache)", config: "baseline", cacheAtStart: "none", site: "seed" },
    { n: 2, label: "Cache, cold (empty at start)", config: "cached", cacheAtStart: "empty", site: "seed" },
    { n: 3, label: "Cache, warm, unchanged site", config: "cached", cacheAtStart: "warm", site: "seed" },
    { n: 4, label: "Cache, warm, data changed", config: "cached", cacheAtStart: "warm", site: "drift" },
  ] as const;

  const rows: AblationRow[] = [];
  for (const p of plan) {
    const catalog = p.site === "drift" ? drift : opts.seed;
    opts.log?.(`\n[${p.n}/4] ${p.label}`);
    const result = await runEval({
      ...common,
      config: p.config,
      catalog,
      tasks: pickTasks(catalog),
      site: p.site,
      ...(p.config === "cached" ? { cache } : {}),
      runId: `${ablationId}-${p.n}-${p.config}-${p.site}`,
      outDir: opts.outDir,
    });
    rows.push({
      label: p.label,
      config: p.config,
      cacheAtStart: p.cacheAtStart,
      site: p.site,
      summary: result.summary,
      records: result.records,
      ...(result.runFile ? { runFile: result.runFile } : {}),
    });
  }

  let reportFile: string | undefined;
  if (opts.outDir) {
    mkdirSync(join(opts.outDir, "reports"), { recursive: true });
    reportFile = join(opts.outDir, "reports", `${ablationId}.md`);
    writeFileSync(reportFile, renderAblation(ablationId, rows));
    const slim = rows.map(({ records: _records, ...r }) => r);
    writeFileSync(join(opts.outDir, "reports", `${ablationId}.json`), `${JSON.stringify(slim, null, 2)}\n`);
  }
  return { ablationId, rows, ...(reportFile ? { reportFile } : {}) };
}

const pct = (x: number | null | undefined) => (x === null || x === undefined ? "n/a" : `${(x * 100).toFixed(1)}%`);
const int = (x: number | null) => (x === null ? "n/a" : Math.round(x).toLocaleString("en-US"));
const sec = (ms: number | null) => (ms === null ? "n/a" : `${(ms / 1000).toFixed(1)} s`);
const usd = (x: number | null) => (x === null ? "n/a" : `$${x.toFixed(4)}`);

export function renderAblation(ablationId: string, rows: AblationRow[]): string {
  const first = rows[0]?.summary;
  // A billed column only when the run went through a gateway that reports what it billed.
  const billed = rows.some((r) => r.summary.billedInr);
  const table = rows
    .map((r) => {
      const s = r.summary;
      const inr = billed ? ` ${s.billedInr ? `₹${s.billedInr.perRun.toFixed(4)}` : "n/a"} |` : "";
      return `| ${r.label} | ${s.succeeded}/${s.tasks} | ${s.llmCallsPerRun?.toFixed(1) ?? "n/a"} | ${int(s.tokensPerRun)} | ${sec(s.p50LatencyMs)} | ${sec(s.p95LatencyMs)} | ${usd(s.costPerRunUsd)} |${inr} ${pct(s.cache?.actionHitRate)} | ${pct(s.cache?.extractHitRate)} |`;
    })
    .join("\n");
  const total = rows.reduce((sum, r) => sum + (r.summary.billedInr?.total ?? 0), 0);
  const runs = rows.map((r) => `- ${r.label}: \`${r.summary.runId}\``).join("\n");
  return `# Ablation ${ablationId}

- Model: \`${first?.model ?? ""}\`, effort \`${first?.effort ?? ""}\`
- Tasks per row: ${first?.tasks ?? 0}

| Config | Task success | LLM calls/run | Tokens/run | p50 latency | p95 latency | $/run |${billed ? " Billed ₹/run |" : ""} Action hit rate | Extract hit rate |
|---|---|---|---|---|---|---|${billed ? "---|" : ""}---|---|
${table}

How to read it:
- Rows run in order against one cache: the cold row fills it, the warm rows use it. "Cold" can still hit,
  because a task can reuse a step an earlier task in the same run already learned.
- "Data changed" is the store with every price up $1.00 and several stock levels changed
  (\`src/store/drift.ts\`). Its checkers use the changed data, so a cached answer served for a changed
  page would fail the task.
- An action hit is a replay with no model call whose element matched its fingerprint and that did what it
  did when learned. Extract calls are answered from the cache only for a request identical to one the model
  already answered (same page content, same question).
- Tokens count input (uncached, cache read and cache write) plus output. Latency is wall-clock per task,
  browser launch included. $/run uses \`src/agent/pricing.ts\` (Anthropic list prices).${
    billed ? `\n- Billed ₹/run is what the gateway reported it billed. All four rows: ₹${total.toFixed(4)}.` : ""
  }

Runs:
${runs}
`;
}
