import type { Summary, TaskRecord } from "./metrics.js";

const fmt = {
  pct: (x: number) => `${(x * 100).toFixed(1)}%`,
  int: (x: number | null) => (x === null ? "n/a" : Math.round(x).toLocaleString("en-US")),
  usd: (x: number | null) => (x === null ? "n/a (no price for a model used)" : `$${x.toFixed(4)}`),
  sec: (ms: number | null) => (ms === null ? "n/a" : `${(ms / 1000).toFixed(1)} s`),
};

function cacheSection(summary: Summary, records: TaskRecord[]): string {
  const c = summary.cache;
  if (!c) return "";
  const rate = (x: number | null) => (x === null ? "n/a" : fmt.pct(x));
  const perTask = records
    .map((r) => {
      const t = r.cache;
      if (!t) return `| ${r.taskId} | | | | |`;
      const fellBack = t.actionMisses + t.actionStale + t.actionReplayFailed;
      return `| ${r.taskId} | ${t.actionHits} | ${fellBack} | ${t.actionDiverged} | ${t.extractHits}/${t.extractHits + t.extractMisses} |`;
    })
    .join("\n");
  return `
## Cache

| Action hit rate | Extract hit rate | Hits | Model chose (miss / stale / replay failed) | Diverged | Model calls avoided |
|---|---|---|---|---|---|
| ${rate(c.actionHitRate)} | ${rate(c.extractHitRate)} | ${c.actionHits} actions, ${c.extractHits} extract calls | ${c.actionMisses} / ${c.actionStale} / ${c.actionReplayFailed} | ${c.actionDiverged} | ${c.callsAvoided} |

An action hit is a replay whose element matched its fingerprint and that did what it did when learned.
"Model calls avoided" counts the calls the hits did not make; the tokens those calls cost when they were
learned total ${fmt.int(c.tokensAvoided)}.

| Task | Action hits | Model chose | Diverged | Extract calls served |
|---|---|---|---|---|
${perTask}
`;
}

function healSection(summary: Summary, records: TaskRecord[]): string {
  const h = summary.heal;
  if (!h) return "";
  const events = records
    .flatMap((r) =>
      r.steps.flatMap((s) =>
        (s.heal ?? []).map(
          (e) =>
            `| ${r.taskId} | ${s.index} | ${e.kind} | ${e.ok ? "yes" : "no"} | ${e.detail.replaceAll("|", "\\|").slice(0, 160)} |`,
        ),
      ),
    )
    .join("\n");
  return `
## Self-heal

| Overlays dismissed | Clicks retried | Bridges | Repairs that failed |
|---|---|---|---|
| ${h.overlaysDismissed} | ${h.clicksRetried} | ${h.bridges} | ${h.failed} |
${
  events
    ? `
| Task | Step | Repair | Worked | What it did |
|---|---|---|---|---|
${events}
`
    : ""
}`;
}

export function renderReport(summary: Summary, records: TaskRecord[]): string {
  const cats = Object.entries(summary.byCategory)
    .map(([c, v]) => `| ${c} | ${v.succeeded}/${v.tasks} |`)
    .join("\n");
  const rows = records
    .map((r) => {
      const why = r.success
        ? ""
        : r.failure
          ? `${r.failure.kind} at step ${r.failure.stepIndex}: ${r.failure.message}`
          : r.problems.join("; ");
      return `| ${r.taskId} | ${r.success ? "pass" : "FAIL"} | ${r.steps.length} | ${r.llmCalls.length} | ${fmt.int(r.tokens.total)} | ${fmt.usd(r.costUsd)} | ${fmt.sec(r.wallMs)} | ${why.replaceAll("|", "\\|").slice(0, 200)} |`;
    })
    .join("\n");
  const kinds = Object.entries(summary.failureKinds)
    .map(([k, n]) => `- ${k}: ${n}`)
    .join("\n");
  return `# Eval run ${summary.runId}

- Config: \`${summary.config}\`, site \`${summary.site}\`, UI \`${summary.ui}\`
- Model: \`${summary.model}\`, effort \`${summary.effort}\`
- Tasks: ${summary.tasks}

## Headline

| Task success | Tokens/run | LLM calls/run | p50 latency | p95 latency | $/run |
|---|---|---|---|---|---|
| ${summary.succeeded}/${summary.tasks} (${fmt.pct(summary.successRate)}) | ${fmt.int(summary.tokensPerRun)} | ${summary.llmCallsPerRun?.toFixed(1) ?? "n/a"} | ${fmt.sec(summary.p50LatencyMs)} | ${fmt.sec(summary.p95LatencyMs)} | ${fmt.usd(summary.costPerRunUsd)} |

${
  summary.billedInr
    ? `Billed by the gateway: ₹${summary.billedInr.perRun.toFixed(4)} per run, ₹${summary.billedInr.total.toFixed(4)} in all. $/run is at Anthropic list prices.\n\n`
    : ""
}Tokens count input (uncached, cache read and cache write) plus output, thinking included.
Latency is wall-clock per task, browser launch included.

## By category

| Category | Passed |
|---|---|
${cats}

## Failures by kind

${kinds || "None."}
${cacheSection(summary, records)}${healSection(summary, records)}
## Tasks

| Task | Result | Steps run | LLM calls | Tokens | Cost | Wall-clock | Why it failed |
|---|---|---|---|---|---|---|---|
${rows}
`;
}
