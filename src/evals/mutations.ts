import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CacheStore } from "../cache/store.js";
import { MUTATIONS, type Mutation, mutatedUi, mutation } from "../mutations/index.js";
import type { Catalog } from "../store/catalog.js";
import { DEFAULT_UI } from "../store/ui.js";
import { buildSuite } from "../tasks/suite.js";
import type { Summary, TaskRecord } from "./metrics.js";
import { type ConfigName, type EvalOptions, runEval } from "./runner.js";

/**
 * The mutations table: how each config copes with each site change in src/mutations/.
 *
 * First a cache is learned on the unchanged store (one "cached" run from empty), as a deployed
 * agent's cache would have been. Then, for every mutation, each config runs the suite on the
 * changed store, each from its own copy of that warm cache:
 *   baseline           the model on every step, no cache
 *   cached             replays checked before (fingerprint) and after (what the action did)
 *   replay-unverified  replays with neither check
 *   self-heal          cached, plus the repairs in src/agent/heal.ts
 *   self-heal, next    self-heal again on the same copy: what the repairs taught the cache
 * The "unchanged" row runs the same columns on the store as it was, for reference.
 */

export const COLUMNS = ["baseline", "cached", "replay-unverified", "self-heal", "self-heal-next"] as const;
export type Column = (typeof COLUMNS)[number];

const CONFIG_OF: Record<Column, ConfigName> = {
  baseline: "baseline",
  cached: "cached",
  "replay-unverified": "replay-unverified",
  "self-heal": "self-heal",
  "self-heal-next": "self-heal",
};

const UNCHANGED: Mutation = {
  id: "unchanged",
  change: "Nothing: the store the cache was learned on.",
  expect: "Nothing.",
  apply: (ui) => ui,
};

export interface MutationsOptions
  extends Omit<EvalOptions, "config" | "catalog" | "tasks" | "site" | "ui" | "cache" | "runId" | "outDir"> {
  seed: Catalog;
  /** Run only these task ids (default: the whole suite). */
  taskIds?: string[];
  /** Run only these mutations (default: all of them). */
  mutationIds?: string[];
  /** Also run the columns on the unchanged store. Default true. */
  control?: boolean;
  /** Root for runs/ and reports/. Null writes nothing (tests). */
  outDir: string | null;
}

export interface MutationCell {
  column: Column;
  summary: Summary;
  /** Tasks that finished every step but whose result the checker rejected: nothing raised an error. */
  wrong: number;
  /** Per task; left out of the JSON report (the run files have them). */
  records: TaskRecord[];
}

export interface MutationRow {
  mutation: Pick<Mutation, "id" | "change" | "expect">;
  cells: MutationCell[];
}

export interface MutationsResult {
  mutationsId: string;
  /** The run that learned the warm cache, on the unchanged store. */
  warm: Summary;
  warmCache: { actions: number; variants: number; extracts: number };
  rows: MutationRow[];
  reportFile?: string;
}

export async function runMutations(opts: MutationsOptions): Promise<MutationsResult> {
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");
  const mutationsId = `${stamp}-mutations-${randomBytes(2).toString("hex")}`;
  const all = buildSuite(opts.seed);
  const tasks = opts.taskIds?.length ? all.filter((t) => opts.taskIds?.includes(t.id)) : all;
  const picked = opts.mutationIds?.length ? opts.mutationIds.map((id) => mutation(id)) : MUTATIONS;
  const mutations = [...(opts.control === false ? [] : [UNCHANGED]), ...picked];
  const { seed, taskIds: _ids, mutationIds: _m, control: _c, ...common } = opts;
  const run = (config: ConfigName, runId: string, extra: Partial<EvalOptions>) =>
    runEval({ ...common, config, catalog: seed, tasks, site: "seed", runId, outDir: opts.outDir, ...extra });

  opts.log?.("\n[warm] learning the cache on the unchanged store");
  const warmCache = CacheStore.memory();
  const warm = await run("cached", `${mutationsId}-warm`, { cache: warmCache, ui: DEFAULT_UI });

  const rows: MutationRow[] = [];
  for (const [i, m] of mutations.entries()) {
    const ui = m === UNCHANGED ? DEFAULT_UI : mutatedUi([m.id]);
    let healCache: CacheStore | undefined;
    const cells: MutationCell[] = [];
    for (const column of COLUMNS) {
      opts.log?.(`\n[${i + 1}/${mutations.length}] ${m.id}: ${column}`);
      const config = CONFIG_OF[column];
      // Every column starts from its own copy of the warm cache, except "next", which continues "self-heal"'s.
      let cache: CacheStore | undefined;
      if (column === "self-heal") healCache = warmCache.clone();
      if (column === "self-heal" || column === "self-heal-next") cache = healCache;
      else if (config !== "baseline") cache = warmCache.clone();
      const result = await run(config, `${mutationsId}-${m.id}-${column}`, { ui, ...(cache ? { cache } : {}) });
      cells.push({
        column,
        summary: result.summary,
        wrong: result.records.filter((r) => r.agentStatus === "completed" && !r.success).length,
        records: result.records,
      });
    }
    rows.push({ mutation: { id: m.id, change: m.change, expect: m.expect }, cells });
  }

  const result: MutationsResult = { mutationsId, warm: warm.summary, warmCache: warmCache.counts(), rows };
  if (opts.outDir) {
    mkdirSync(join(opts.outDir, "reports"), { recursive: true });
    const reportFile = join(opts.outDir, "reports", `${mutationsId}.md`);
    writeFileSync(reportFile, renderMutations(result));
    const slim = { ...result, rows: rows.map((r) => ({ ...r, cells: r.cells.map(({ records: _r, ...c }) => c) })) };
    writeFileSync(join(opts.outDir, "reports", `${mutationsId}.json`), `${JSON.stringify(slim, null, 2)}\n`);
    result.reportFile = reportFile;
  }
  return result;
}

const HEADERS: Record<Column, string> = {
  baseline: "Baseline (no cache)",
  cached: "Cached (checked replay)",
  "replay-unverified": "Replay, unchecked",
  "self-heal": "Self-heal",
  "self-heal-next": "Self-heal, next run",
};

function cellText(c: MutationCell): string {
  const s = c.summary;
  const wrong = c.wrong ? `, **${c.wrong} wrong**` : "";
  return `${s.succeeded}/${s.tasks}${wrong} · ${s.llmCallsPerRun?.toFixed(1) ?? "n/a"} calls`;
}

function failureText(c: MutationCell): string {
  const kinds = Object.entries(c.summary.failureKinds)
    .filter(([k]) => k !== "wrong_answer")
    .map(([k, n]) => `${k} ${n}`);
  if (c.wrong) kinds.push(`wrong answer ${c.wrong}`);
  return kinds.length ? kinds.join(", ") : "none";
}

export function renderMutations(r: MutationsResult): string {
  const first = r.warm;
  const head = `| Site | ${COLUMNS.map((c) => HEADERS[c]).join(" | ")} |\n|---|${COLUMNS.map(() => "---").join("|")}|`;
  const table = r.rows.map((row) => `| ${row.mutation.id} | ${row.cells.map(cellText).join(" | ")} |`).join("\n");
  const failures = r.rows.map((row) => `| ${row.mutation.id} | ${row.cells.map(failureText).join(" | ")} |`).join("\n");
  const heals = r.rows
    .map((row) => {
      const cell = (col: Column) => row.cells.find((c) => c.column === col)?.summary.heal;
      const h = cell("self-heal");
      const n = cell("self-heal-next");
      const f = (x: typeof h) =>
        x ? `${x.overlaysDismissed} / ${x.clicksRetried} / ${x.bridges} / ${x.failed}` : "n/a";
      return `| ${row.mutation.id} | ${f(h)} | ${f(n)} |`;
    })
    .join("\n");
  const defs = r.rows
    .map((row) => `- **${row.mutation.id}**: ${row.mutation.change} Expected: ${row.mutation.expect}`)
    .join("\n");
  const runs = r.rows
    .flatMap((row) => row.cells.map((c) => `- ${row.mutation.id}, ${HEADERS[c.column]}: \`${c.summary.runId}\``))
    .join("\n");
  return `# Mutations ${r.mutationsId}

- Model: \`${first.model}\`, effort \`${first.effort}\`
- Tasks per run: ${first.tasks}
- Warm cache, learned on the unchanged store: ${first.succeeded}/${first.tasks} tasks passed;
  ${r.warmCache.actions} steps (${r.warmCache.variants} variants), ${r.warmCache.extracts} extraction answers.
  Every column but the baseline starts from its own copy of it.

Each cell: tasks passed, then tasks that finished with a **wrong** result and no error (the
checker caught it; in production nothing would), then model calls per task.

${head}
${table}

## How each run failed

| Site | ${COLUMNS.map((c) => HEADERS[c]).join(" | ")} |
|---|${COLUMNS.map(() => "---").join("|")}|
${failures}

## Self-heal repairs

Overlays dismissed / clicks retried / bridges / repairs that failed, summed over the run.

| Site | Self-heal | Self-heal, next run |
|---|---|---|
${heals}

## The mutations

${defs}

Runs (one \`evals/runs/<id>.jsonl\` each):
- warm cache: \`${first.runId}\`
${runs}
`;
}
