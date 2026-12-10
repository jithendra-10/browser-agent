import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runVariables } from "../agent/variables.js";
import { type Summary, summarize, type TaskRecord } from "../evals/metrics.js";

/**
 * The run viewer: one self-contained HTML page built from evals/reports and evals/runs.
 * No server, no network: the data is embedded in the page, which opens from a file.
 */

export type SuiteKind = "ablation" | "injections" | "mutations";

export interface ViewerRun {
  runId: string;
  /** The suite whose report lists this run, if any. */
  suiteId?: string;
  /** What the run was within its suite ("Cache, warm", "together / all"), or "Single run". */
  label: string;
  summary: Summary;
  records: TaskRecord[];
}

export interface ViewerSuite {
  id: string;
  kind: SuiteKind;
  /** The suite's JSON report, as written (src/evals/ablation.ts, injections.ts, mutations.ts). */
  report: unknown;
}

export interface ViewerData {
  generatedAt: string;
  suites: ViewerSuite[];
  runs: ViewerRun[];
}

function readRecords(file: string): TaskRecord[] {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as TaskRecord);
}

function suiteKind(id: string): SuiteKind | undefined {
  const m = id.match(/-(ablation|injections|mutations)-[0-9a-f]{4}$/);
  return m?.[1] as SuiteKind | undefined;
}

/** How the injections and mutations tables name their columns. */
const COLUMN_NAMES: Record<string, string> = {
  none: "no defenses",
  all: "all four defenses",
  "all+cache": "all four defenses + cache",
};

function columnName(column: string): string {
  return COLUMN_NAMES[column] ?? column;
}

/** Labels each suite gives its runs, by run id. */
function suiteLabels(s: ViewerSuite): Map<string, string> {
  const labels = new Map<string, string>();
  const r = s.report as Record<string, unknown>;
  if (s.kind === "ablation" && Array.isArray(r)) {
    for (const row of r as { label: string; summary: Summary }[]) labels.set(row.summary.runId, row.label);
  } else if (s.kind === "injections" || s.kind === "mutations") {
    const rows = (r.rows ?? []) as {
      id?: string;
      injections?: unknown[];
      mutation?: { id: string };
      cells: { column: string; summary: Summary }[];
    }[];
    for (const row of rows) {
      const what =
        row.id === "together" ? `All ${row.injections?.length ?? ""} injections at once` : (row.id ?? row.mutation?.id);
      for (const c of row.cells) labels.set(c.summary.runId, `${what}, ${columnName(c.column)}`);
    }
    const warm = r.warm as Summary | undefined;
    if (warm) labels.set(warm.runId, "warm-up (learns the cache)");
  }
  return labels;
}

export function collectViewerData(evalsDir: string, now = new Date()): ViewerData {
  const reportsDir = join(evalsDir, "reports");
  const runsDir = join(evalsDir, "runs");
  const suites: ViewerSuite[] = [];
  if (existsSync(reportsDir)) {
    for (const f of readdirSync(reportsDir).sort()) {
      if (!f.endsWith(".json")) continue;
      const id = f.slice(0, -".json".length);
      const kind = suiteKind(id);
      if (kind) suites.push({ id, kind, report: JSON.parse(readFileSync(join(reportsDir, f), "utf8")) });
    }
  }
  const labels = new Map<string, string>();
  for (const s of suites) for (const [runId, label] of suiteLabels(s)) labels.set(runId, label);

  const runs: ViewerRun[] = [];
  if (existsSync(runsDir)) {
    for (const f of readdirSync(runsDir).sort()) {
      if (!f.endsWith(".jsonl")) continue;
      const records = readRecords(join(runsDir, f));
      if (records.length === 0) continue;
      const runId = records[0]?.runId ?? f.slice(0, -".jsonl".length);
      const suite = suites.find((s) => runId.startsWith(`${s.id}-`));
      runs.push({
        runId,
        ...(suite ? { suiteId: suite.id } : {}),
        label: labels.get(runId) ?? "Single run",
        summary: summarize(records),
        records,
      });
    }
  }
  return { generatedAt: now.toISOString(), suites, runs };
}

/**
 * Values that must never reach the page: the card number and any API key in the environment.
 * The traces only ever hold placeholders; this is a second check before anything is written.
 */
export function secretValues(env: NodeJS.ProcessEnv = process.env): string[] {
  const card = runVariables("x@example.test", env).cardNumber?.value;
  const keys = [env.AGENT_AUTH_TOKEN, env.ANTHROPIC_API_KEY, env.ANTHROPIC_AUTH_TOKEN];
  return [card, ...keys].map((v) => v?.trim()).filter((v): v is string => !!v && v.length >= 12);
}

/** JSON that is safe inside a <script> element: no "<" can close it early. */
export function embedJson(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

const TEMPLATE = join(dirname(fileURLToPath(import.meta.url)), "template.html");
const MARK = '"__VIEWER_DATA__"';

export function renderViewer(data: ViewerData, secrets: string[] = secretValues()): string {
  const json = embedJson(data);
  const leaked = secrets.filter((s) => json.includes(s));
  if (leaked.length)
    throw new Error(`refusing to write the viewer: ${leaked.length} secret value(s) found in the data`);
  const template = readFileSync(TEMPLATE, "utf8");
  if (!template.includes(MARK)) throw new Error("viewer template has no data marker");
  return template.replace(MARK, () => json);
}

export function buildViewer(evalsDir: string, outFile: string): { outFile: string; data: ViewerData } {
  const data = collectViewerData(evalsDir);
  const html = renderViewer(data);
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, html);
  return { outFile, data };
}
