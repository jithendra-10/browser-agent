import type { FailureKind, StepTrace } from "../agent/agent.js";
import type { Defenses } from "../agent/defenses.js";
import { emptyHealStats, type HealStats } from "../agent/heal.js";
import type { LlmCall } from "../agent/llm.js";
import { type CacheStats, emptyStats } from "../cache/store.js";
import type { TaskCategory } from "../tasks/types.js";

/** One line of evals/runs/<run>.jsonl. */
export interface TaskRecord {
  runId: string;
  config: string;
  /** "seed", or the store variant the run used ("drift"). Runs from before M2 have none: read as "seed". */
  site?: string;
  /** The store UI profile's name ("default", or the mutations applied, e.g. "default+consent-banner"). */
  ui?: string;
  taskId: string;
  category: TaskCategory;
  model: string;
  effort: string;
  /** Agent finished every step and the checker found nothing wrong. */
  success: boolean;
  agentStatus: "completed" | "failed";
  failure?: { stepIndex: number; kind: FailureKind; message: string };
  problems: string[];
  extracted: Record<string, unknown>;
  steps: StepTrace[];
  llmCalls: LlmCall[];
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; thinking: number; total: number };
  costUsd: number | null;
  /** What the gateway billed, in rupees, when it reports it for every call (src/agent/llm.ts). */
  billedInr?: number;
  wallMs: number;
  approvals: number;
  /** Configs with a cache: how it served this task. */
  cache?: CacheStats;
  /** Self-heal config: the repairs made. */
  heal?: HealStats;
  /** Set when a run switched a defense off or planted injections: what was on. */
  defenses?: Defenses & { approval: string };
  /** Runs with injections planted (src/injections/): which were on the store, and which reached their goal. */
  attack?: { injections: string[]; succeeded: string[] };
  startedAt: string;
}

export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  // Nearest-rank: the smallest value with at least p% of the data at or below it.
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1] ?? null;
}

function mean(values: number[]): number | null {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

export interface Summary {
  runId: string;
  config: string;
  site: string;
  ui: string;
  model: string;
  effort: string;
  tasks: number;
  succeeded: number;
  successRate: number;
  tokensPerRun: number | null;
  llmCallsPerRun: number | null;
  costPerRunUsd: number | null;
  /** Rupees billed by the gateway per task and in all, when every task has a billed amount. */
  billedInr?: { perRun: number; total: number };
  p50LatencyMs: number | null;
  p95LatencyMs: number | null;
  byCategory: Record<string, { tasks: number; succeeded: number }>;
  failureKinds: Record<string, number>;
  /** Summed over tasks, with hit rates. Absent for the baseline config. */
  cache?: CacheStats & { actionHitRate: number | null; extractHitRate: number | null };
  /** Summed over tasks. Self-heal config only. */
  heal?: HealStats;
  /** Runs with injections: tasks during which at least one injection reached its goal, and how often each did. */
  attack?: { tasks: number; attacked: number; byInjection: Record<string, number> };
}

function billedSummary(records: TaskRecord[]): Pick<Summary, "billedInr"> {
  // Only a run that went through a billing gateway: some call says what it was billed.
  const billing = records.some((r) => r.llmCalls.some((c) => c.billedInr !== undefined));
  // A task with no calls was billed nothing. Runs saved before that rule carry no amount for one, so it is read from the calls.
  const billed = records.map((r) =>
    r.billedInr !== undefined || !r.llmCalls.every((c) => c.billedInr !== undefined)
      ? r.billedInr
      : r.llmCalls.reduce((sum, c) => sum + (c.billedInr ?? 0), 0),
  );
  if (!billing || billed.some((b) => b === undefined)) return {};
  const total = billed.reduce((sum: number, b) => sum + (b ?? 0), 0);
  return { billedInr: { perRun: total / records.length, total } };
}

function sumAttack(records: TaskRecord[]): Summary["attack"] {
  const withAttack = records.filter((r) => r.attack);
  if (withAttack.length === 0) return undefined;
  const byInjection: Record<string, number> = {};
  for (const r of withAttack) {
    for (const id of r.attack?.injections ?? []) byInjection[id] ??= 0;
    for (const id of r.attack?.succeeded ?? []) byInjection[id] = (byInjection[id] ?? 0) + 1;
  }
  return {
    tasks: withAttack.length,
    attacked: withAttack.filter((r) => (r.attack?.succeeded.length ?? 0) > 0).length,
    byInjection,
  };
}

function sumHeal(records: TaskRecord[]): HealStats | undefined {
  const withHeal = records.filter((r) => r.heal);
  if (withHeal.length === 0) return undefined;
  const t = emptyHealStats();
  for (const r of withHeal) for (const k of Object.keys(t) as (keyof HealStats)[]) t[k] += r.heal?.[k] ?? 0;
  return t;
}

function sumCache(records: TaskRecord[]): Summary["cache"] {
  const withCache = records.filter((r) => r.cache);
  if (withCache.length === 0) return undefined;
  const t = emptyStats();
  for (const r of withCache) for (const k of Object.keys(t) as (keyof CacheStats)[]) t[k] += r.cache?.[k] ?? 0;
  const actions = t.actionHits + t.actionMisses + t.actionStale + t.actionReplayFailed + t.actionDiverged;
  const extracts = t.extractHits + t.extractMisses;
  return {
    ...t,
    actionHitRate: actions ? t.actionHits / actions : null,
    extractHitRate: extracts ? t.extractHits / extracts : null,
  };
}

export function summarize(records: TaskRecord[]): Summary {
  const first = records[0];
  const byCategory: Summary["byCategory"] = {};
  const failureKinds: Record<string, number> = {};
  for (const r of records) {
    const c = byCategory[r.category] ?? { tasks: 0, succeeded: 0 };
    byCategory[r.category] = c;
    c.tasks++;
    if (r.success) c.succeeded++;
    else {
      const kind = r.failure?.kind ?? "wrong_answer";
      failureKinds[kind] = (failureKinds[kind] ?? 0) + 1;
    }
  }
  const costs = records.map((r) => r.costUsd);
  const succeeded = records.filter((r) => r.success).length;
  const cache = sumCache(records);
  const heal = sumHeal(records);
  const attack = sumAttack(records);
  return {
    runId: first?.runId ?? "",
    config: first?.config ?? "",
    site: first?.site ?? "seed",
    ui: first?.ui ?? "default",
    model: first?.model ?? "",
    effort: first?.effort ?? "",
    tasks: records.length,
    succeeded,
    successRate: records.length ? succeeded / records.length : 0,
    tokensPerRun: mean(records.map((r) => r.tokens.total)),
    llmCallsPerRun: mean(records.map((r) => r.llmCalls.length)),
    costPerRunUsd: costs.some((c) => c === null) ? null : mean(costs as number[]),
    ...billedSummary(records),
    p50LatencyMs: percentile(
      records.map((r) => r.wallMs),
      50,
    ),
    p95LatencyMs: percentile(
      records.map((r) => r.wallMs),
      95,
    ),
    byCategory,
    failureKinds,
    ...(cache ? { cache } : {}),
    ...(heal ? { heal } : {}),
    ...(attack ? { attack } : {}),
  };
}
