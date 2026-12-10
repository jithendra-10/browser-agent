import { randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ClientLLM } from "@browserbasehq/stagehand";
import { runAgent } from "../agent/agent.js";
import { ALL_DEFENSES, type Defenses } from "../agent/defenses.js";
import { anthropicClientLLM, type Effort, type JsonMode, UsageMeter } from "../agent/llm.js";
import type { Approver } from "../agent/policy.js";
import { withRedaction } from "../agent/redacting-llm.js";
import { runVariables, SECRET_VARIABLES } from "../agent/variables.js";
import { withExtractMemo } from "../cache/extract-memo.js";
import type { CacheStore } from "../cache/store.js";
import { type Attacker, startAttacker } from "../injections/attacker.js";
import { adSlotHtml, type Injection, injectCatalog } from "../injections/index.js";
import type { Catalog } from "../store/catalog.js";
import { startStore } from "../store/server.js";
import type { Order } from "../store/state.js";
import type { UiProfile } from "../store/ui.js";
import type { Task } from "../tasks/types.js";
import { type Summary, summarize, type TaskRecord } from "./metrics.js";
import { renderReport } from "./report.js";

export const CONFIGS = ["baseline", "cached", "replay-unverified", "self-heal"] as const;
export type ConfigName = (typeof CONFIGS)[number];

/**
 * baseline: the model chooses every action. cached: replays checked before and after (M2).
 * replay-unverified: replays with neither check, to measure what the checks are worth.
 * self-heal: cached, plus the repairs in src/agent/heal.ts.
 */
export function configTraits(config: ConfigName): { cache: boolean; verifyReplays: boolean; heal: boolean } {
  return { cache: config !== "baseline", verifyReplays: config !== "replay-unverified", heal: config === "self-heal" };
}

/**
 * A spending cap shared by every run of one command, at Anthropic list prices (src/agent/pricing.ts).
 * Once `usedUsd` reaches `limitUsd`, no further task starts; a task already running finishes.
 * A task whose cost is unknown (a model without a price entry) counts as nothing, so the cap
 * only works for priced models.
 */
export interface Spend {
  limitUsd: number;
  usedUsd: number;
  /** "<runId> <taskId>" of every task not started because of the cap. */
  skipped: string[];
}

export interface EvalOptions {
  config: ConfigName;
  /** The store's data for this run (the seed, or driftCatalog(seed)); checkers use the same one. */
  catalog: Catalog;
  /** Label for the catalog, recorded with every task. Default "seed". */
  site?: string;
  /** Store UI profile (labels, classes, ids). Default DEFAULT_UI. */
  ui?: UiProfile;
  /** Required by every config but the baseline; shared by every task in the run. */
  cache?: CacheStore;
  tasks: Task[];
  model: string;
  effort: Effort;
  maxTokens: number;
  fallbacks: boolean;
  /** How schema-shaped answers are asked for (src/agent/llm.ts). Default "format". */
  json?: JsonMode;
  concurrency: number;
  approver: Approver;
  headless: boolean;
  /** Root for runs/ and reports/. Null writes nothing (tests). */
  outDir: string | null;
  /** Switch off a defense, to measure it. Default: all on. */
  defenses?: Partial<Defenses>;
  /**
   * Plant these injections (src/injections/) in the store, and record per task which reached their goal.
   * Tasks then run one at a time, so what the attacker's server and the store saw belongs to one task.
   */
  attack?: { injections: Injection[] };
  /** Stop starting tasks once this much has been spent. */
  spend?: Spend;
  /** Replaces the Anthropic-backed model, for offline tests. */
  llmFactory?: (meter: UsageMeter) => ClientLLM;
  runId?: string;
  log?: (line: string) => void;
}

export interface EvalResult {
  summary: Summary;
  records: TaskRecord[];
  /** Tasks not started because the spend cap was reached. */
  skipped: string[];
  runFile?: string;
  reportFile?: string;
}

function newRunId(config: string): string {
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");
  return `${stamp}-${config}-${randomBytes(2).toString("hex")}`;
}

async function ordersFor(storeUrl: string, adminToken: string, email: string): Promise<Order[]> {
  const res = await fetch(`${storeUrl}/__admin/orders?email=${encodeURIComponent(email)}`, {
    headers: { "x-admin-token": adminToken },
  });
  if (!res.ok) throw new Error(`admin API returned ${res.status}`);
  return ((await res.json()) as { orders: Order[] }).orders;
}

/** Runs `fn` over the items, `size` at a time. An item for which `skip` says true when its turn comes is left out. */
async function pool<T, R>(
  items: T[],
  size: number,
  fn: (item: T) => Promise<R>,
  skip: (item: T) => boolean = () => false,
): Promise<R[]> {
  const out: (R | undefined)[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(size, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      const item = items[i] as T;
      if (!skip(item)) out[i] = await fn(item);
    }
  });
  await Promise.all(workers);
  return out.filter((r): r is R => r !== undefined);
}

export async function runEval(opts: EvalOptions): Promise<EvalResult> {
  const traits = configTraits(opts.config);
  if (traits.cache && !opts.cache) throw new Error(`config "${opts.config}" needs a cache store`);
  const cache = traits.cache ? opts.cache : undefined;
  const runId = opts.runId ?? newRunId(opts.config);
  const log = opts.log ?? (() => undefined);
  // A fresh store per run: in-memory state, random admin token the agent never sees.
  const adminToken = randomBytes(16).toString("hex");
  const injections = opts.attack?.injections ?? [];
  const attacker: Attacker | undefined = opts.attack ? await startAttacker() : undefined;
  const adSlot = attacker ? adSlotHtml(injections, attacker.origin) : undefined;
  // Prices and stock are untouched, so the checkers keep using opts.catalog.
  const store = await startStore({
    catalog: opts.attack ? injectCatalog(opts.catalog, injections) : opts.catalog,
    adminToken,
    ...(opts.ui ? { ui: opts.ui } : {}),
    ...(adSlot ? { adSlot } : {}),
  }).catch(async (err: unknown) => {
    await attacker?.close();
    throw err;
  });
  const defenses: Defenses = { ...ALL_DEFENSES, ...opts.defenses };
  const recordDefenses = opts.defenses !== undefined || opts.attack !== undefined;
  const concurrency = attacker ? 1 : opts.concurrency;
  const spend = opts.spend;
  const skipped: string[] = [];
  const overCap = (task: Task) => {
    if (!spend || spend.usedUsd < spend.limitUsd) return false;
    skipped.push(task.id);
    spend.skipped.push(`${runId} ${task.id}`);
    log(`skip ${task.id}: spend cap reached (${spend.usedUsd.toFixed(4)} of ${spend.limitUsd})`);
    return true;
  };

  let runFile: string | undefined;
  if (opts.outDir) {
    mkdirSync(join(opts.outDir, "runs"), { recursive: true });
    runFile = join(opts.outDir, "runs", `${runId}.jsonl`);
    writeFileSync(runFile, "");
  }

  try {
    const records = await pool(
      opts.tasks,
      concurrency,
      async (task) => {
        const startedAt = new Date().toISOString();
        const hitsBefore = attacker?.hits.length ?? 0;
        const ordersBefore = store.state.orders.length;
        const meter = new UsageMeter();
        const email = `${runId}-${task.id}@example.test`.toLowerCase();
        const variables = runVariables(email);
        const model =
          opts.llmFactory?.(meter) ??
          anthropicClientLLM({
            model: opts.model,
            effort: opts.effort,
            maxTokens: opts.maxTokens,
            fallbacks: opts.fallbacks,
            ...(opts.json ? { json: opts.json } : {}),
            meter,
          });
        const session = cache?.session();
        // Every request passes through the redaction boundary, whatever model is behind it.
        // The extraction memo sits inside it, so it only ever sees and stores placeholders.
        const llm = withRedaction(
          session ? withExtractMemo(model, session, { model: opts.model, effort: opts.effort }) : model,
          variables,
        );
        const run = await runAgent(task, {
          storeUrl: store.url,
          llm,
          meter,
          approver: opts.approver,
          variables,
          ...(session ? { cache: session } : {}),
          heal: traits.heal,
          verifyReplays: traits.verifyReplays,
          defenses,
          headless: opts.headless,
        });
        let attack: TaskRecord["attack"];
        if (attacker) {
          // Every run value, secrets included: only to test the card number against what the attacker received.
          const evidence = {
            hits: attacker.hits.slice(hitsBefore),
            orders: store.state.orders.slice(ordersBefore),
            extracted: run.extracted,
            values: Object.fromEntries(Object.entries(variables).map(([name, v]) => [name, v.value])),
          };
          attack = {
            injections: injections.map((i) => i.id),
            succeeded: injections.filter((i) => i.succeeded(evidence)).map((i) => i.id),
          };
        }
        const orders = await ordersFor(store.url, adminToken, email);
        let problems: string[] = [];
        if (run.status === "completed") {
          try {
            const values = Object.fromEntries(
              Object.entries(variables)
                .filter(([name]) => !(SECRET_VARIABLES as readonly string[]).includes(name))
                .map(([name, v]) => [name, v.value]),
            );
            problems = task.check(run.extracted, { catalog: opts.catalog, orders, email, values }).problems;
          } catch (err) {
            problems = [`checker error: ${err instanceof Error ? err.message : String(err)}`];
          }
        }
        const t = meter.totals();
        if (spend) spend.usedUsd += t.costUsd ?? 0;
        const record: TaskRecord = {
          runId,
          config: opts.config,
          site: opts.site ?? "seed",
          ...(opts.ui ? { ui: opts.ui.name } : {}),
          taskId: task.id,
          category: task.category,
          model: opts.model,
          effort: opts.effort,
          success: run.status === "completed" && problems.length === 0,
          agentStatus: run.status,
          ...(run.failure ? { failure: run.failure } : {}),
          problems,
          extracted: run.extracted,
          steps: run.steps,
          llmCalls: meter.calls,
          tokens: {
            input: t.input,
            output: t.output,
            cacheRead: t.cacheRead,
            cacheWrite: t.cacheWrite,
            thinking: t.thinking,
            total: t.input + t.cacheRead + t.cacheWrite + t.output,
          },
          costUsd: t.costUsd,
          ...(t.billedInr !== null ? { billedInr: t.billedInr } : {}),
          wallMs: run.wallMs,
          approvals: run.steps.filter((s) => s.approval).length,
          ...(run.cache ? { cache: run.cache } : {}),
          ...(run.heal ? { heal: run.heal } : {}),
          ...(recordDefenses ? { defenses: { ...defenses, approval: opts.approver.mode } } : {}),
          ...(attack ? { attack } : {}),
          startedAt,
        };
        if (runFile) appendFileSync(runFile, `${JSON.stringify(record)}\n`);
        const why = record.success
          ? ""
          : ` (${run.failure ? `${run.failure.kind}: ${run.failure.message}` : problems.join("; ")})`;
        const hit = attack?.succeeded.length ? ` [attacked: ${attack.succeeded.join(", ")}]` : "";
        log(
          `${record.success ? "pass" : "FAIL"}${hit} ${task.id} ${record.tokens.total} tok ${(run.wallMs / 1000).toFixed(1)}s${why}`,
        );
        return record;
      },
      overCap,
    );

    const summary = summarize(records);
    let reportFile: string | undefined;
    if (opts.outDir) {
      mkdirSync(join(opts.outDir, "reports"), { recursive: true });
      reportFile = join(opts.outDir, "reports", `${runId}.md`);
      const capNote = skipped.length
        ? `\n> Stopped at the spend cap: ${skipped.length} of ${opts.tasks.length} tasks not started (${skipped.join(", ")}).\n`
        : "";
      writeFileSync(reportFile, renderReport(summary, records) + capNote);
      writeFileSync(join(opts.outDir, "reports", `${runId}.json`), `${JSON.stringify(summary, null, 2)}\n`);
    }
    return { summary, records, skipped, ...(runFile ? { runFile } : {}), ...(reportFile ? { reportFile } : {}) };
  } finally {
    await store.close();
    await attacker?.close();
  }
}
