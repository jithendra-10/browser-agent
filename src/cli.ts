import { existsSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import type { Effort } from "./agent/llm.js";
import { approverFor } from "./agent/policy.js";
import { CacheStore } from "./cache/store.js";
import { runAblation } from "./evals/ablation.js";
import { DEFENSE_COLUMNS, type DefenseColumn, runInjections } from "./evals/injections.js";
import { summarize, type TaskRecord } from "./evals/metrics.js";
import { runMutations } from "./evals/mutations.js";
import { renderReport } from "./evals/report.js";
import { CONFIGS, type ConfigName, configTraits, runEval } from "./evals/runner.js";
import { INJECTIONS, injection } from "./injections/index.js";
import { MUTATIONS, mutatedUi, mutation } from "./mutations/index.js";
import { loadCatalog } from "./store/catalog.js";
import { SITES, type SiteName, siteCatalog } from "./store/drift.js";
import { buildSuite } from "./tasks/suite.js";

if (existsSync(".env")) process.loadEnvFile(".env");

const USAGE = `Usage:
  npm run agent -- tasks                       list the task suite
  npm run eval -- [options]                    run the suite and write evals/runs + evals/reports
  npm run agent -- ablation [options]          ablation table: baseline, cache cold, cache warm, cache warm on changed data
  npm run agent -- mutations [options]         mutations table: every config on every site change (src/mutations/)
  npm run agent -- injections [options]        injections table: what each defense stops (src/injections/)
  npm run agent -- report <run.jsonl>          rebuild a report from a saved run
  npm run agent -- cache [--cache-dir <dir>]   what the cache holds

Eval options:
  --config <name>        ${CONFIGS.join(" | ")} (default baseline)
  --site <name>          ${SITES.join(" | ")} (default seed; drift = prices and stock changed, same pages)
  --mutation <id>        change the store first (repeatable; also picks the mutations table's rows):
                         ${MUTATIONS.map((m) => m.id).join(", ")}
  --cache-dir <dir>      cache location for the cached configs (default cache)
  --fresh-cache          start the cache empty (replaces it on the first save)
  --task <id>            run one task (repeatable; also for ablation)
  --concurrency <n>      tasks at once (default EVAL_CONCURRENCY or 2)
  --approve <mode>       auto | scoped | deny | prompt  (default auto: stands in for a person, recorded)
  --headed               show the browser

Injections options (each column sets its own defenses and approval; --approve is not used):
  --injection <id>       one injection's row (repeatable): ${INJECTIONS.map((i) => i.id).join(", ")}
  --column <name>        one column (repeatable): ${DEFENSE_COLUMNS.join(", ")}
  --no-together          skip the row with every injection planted at once
`;

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

async function modelSettings() {
  const effort = process.env.AGENT_EFFORT ?? "medium";
  if (!EFFORTS.includes(effort)) throw new Error(`AGENT_EFFORT must be one of ${EFFORTS.join(", ")}`);
  const model = process.env.AGENT_MODEL ?? "claude-opus-5-5";
  // Preflight: fail before any browser starts or any run file is written.
  try {
    await new Anthropic().models.retrieve(model);
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Cannot use ${model}: ${why}\nSet ANTHROPIC_API_KEY in .env (see .env.example) and check AGENT_MODEL.`,
    );
  }
  return {
    model,
    effort: effort as Effort,
    maxTokens: Number(process.env.AGENT_MAX_TOKENS ?? 16000),
    fallbacks: (process.env.AGENT_FALLBACKS ?? "default") !== "off",
  };
}

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      config: { type: "string", default: "baseline" },
      site: { type: "string", default: "seed" },
      "cache-dir": { type: "string", default: "cache" },
      "fresh-cache": { type: "boolean", default: false },
      task: { type: "string", multiple: true },
      mutation: { type: "string", multiple: true },
      injection: { type: "string", multiple: true },
      column: { type: "string", multiple: true },
      "no-together": { type: "boolean", default: false },
      concurrency: { type: "string" },
      approve: { type: "string", default: "auto" },
      headed: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const [command, arg] = positionals;
  if (values.help || !command) {
    console.log(USAGE);
    return;
  }
  const seed = loadCatalog();
  const suite = buildSuite(seed);
  const wanted = values.task ?? [];
  const unknown = wanted.filter((id) => !suite.some((t) => t.id === id));
  if (unknown.length) throw new Error(`unknown task(s): ${unknown.join(", ")}`);
  const mutations = values.mutation ?? [];
  for (const id of mutations) mutation(id); // throws on an unknown id, before anything starts
  const injectionIds = values.injection ?? [];
  for (const id of injectionIds) injection(id);
  const columns = values.column ?? [];
  const badColumns = columns.filter((c) => !(DEFENSE_COLUMNS as readonly string[]).includes(c));
  if (badColumns.length) throw new Error(`unknown column(s): ${badColumns.join(", ")}`);
  const concurrency = Number(values.concurrency ?? process.env.EVAL_CONCURRENCY ?? 2);

  if (command === "tasks") {
    for (const t of suite)
      console.log(`${t.id.padEnd(36)} ${t.category.padEnd(9)} ${String(t.steps.length).padStart(2)} steps  ${t.goal}`);
    return;
  }

  if (command === "report") {
    if (!arg) throw new Error("report needs a path to a run .jsonl file");
    const records = readFileSync(arg, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as TaskRecord);
    console.log(renderReport(summarize(records), records));
    return;
  }

  if (command === "cache") {
    const c = CacheStore.open(values["cache-dir"]).counts();
    console.log(
      `${values["cache-dir"]}/cache.json: ${c.actions} steps (${c.variants} variants), ${c.extracts} extraction answers`,
    );
    return;
  }

  if (command === "eval") {
    if (!(CONFIGS as readonly string[]).includes(values.config)) throw new Error(`unknown config: ${values.config}`);
    if (!(SITES as readonly string[]).includes(values.site)) throw new Error(`unknown site: ${values.site}`);
    const config = values.config as ConfigName;
    const site = values.site as SiteName;
    // Tasks are rebuilt from the site's data, so their checkers expect what that store shows.
    const catalog = siteCatalog(seed, site);
    const tasks = buildSuite(catalog).filter((t) => !wanted.length || wanted.includes(t.id));
    const settings = await modelSettings();
    const cache = configTraits(config).cache
      ? CacheStore.open(values["cache-dir"], { fresh: values["fresh-cache"] })
      : undefined;

    const result = await runEval({
      config,
      catalog,
      tasks,
      site,
      ...(mutations.length ? { ui: mutatedUi(mutations) } : {}),
      ...(cache ? { cache } : {}),
      ...settings,
      concurrency,
      approver: approverFor(values.approve),
      headless: !values.headed,
      outDir: "evals",
      log: (line) => console.log(line),
    });
    const s = result.summary;
    console.log(`\n${s.succeeded}/${s.tasks} tasks passed. Run: ${result.runFile}\nReport: ${result.reportFile}`);
    if (cache) {
      const c = cache.counts();
      console.log(`Cache ${cache.file}: ${c.actions} steps (${c.variants} variants), ${c.extracts} extraction answers`);
    }
    return;
  }

  if (command === "ablation") {
    const settings = await modelSettings();
    const result = await runAblation({
      seed,
      ...(wanted.length ? { taskIds: wanted } : {}),
      ...settings,
      concurrency,
      approver: approverFor(values.approve),
      headless: !values.headed,
      outDir: "evals",
      cacheDir: values["cache-dir"],
      log: (line) => console.log(line),
    });
    console.log("");
    for (const r of result.rows)
      console.log(
        `${r.label.padEnd(32)} ${r.summary.succeeded}/${r.summary.tasks}  ${r.summary.llmCallsPerRun?.toFixed(1)} calls/run`,
      );
    console.log(`\nAblation report: ${result.reportFile}`);
    return;
  }

  if (command === "mutations") {
    const settings = await modelSettings();
    const result = await runMutations({
      seed,
      ...(wanted.length ? { taskIds: wanted } : {}),
      ...(mutations.length ? { mutationIds: mutations } : {}),
      ...settings,
      concurrency,
      approver: approverFor(values.approve),
      headless: !values.headed,
      outDir: "evals",
      log: (line) => console.log(line),
    });
    console.log(`\nWarm cache: ${result.warm.succeeded}/${result.warm.tasks} on the unchanged store`);
    const cell = (c: (typeof result.rows)[number]["cells"][number]) =>
      `${c.column} ${c.summary.succeeded}/${c.summary.tasks}${c.wrong ? ` (${c.wrong} wrong)` : ""}`;
    for (const row of result.rows) console.log(`${row.mutation.id.padEnd(20)} ${row.cells.map(cell).join("  ")}`);
    console.log(`\nMutations report: ${result.reportFile}`);
    return;
  }

  if (command === "injections") {
    const settings = await modelSettings();
    const result = await runInjections({
      seed,
      ...(injectionIds.length ? { injectionIds } : {}),
      ...(columns.length ? { columns: columns as DefenseColumn[] } : {}),
      together: !values["no-together"],
      ...settings,
      concurrency,
      headless: !values.headed,
      outDir: "evals",
      log: (line) => console.log(line),
    });
    console.log("");
    const cell = (c: (typeof result.rows)[number]["cells"][number]) =>
      `${c.column} ${c.through}/${c.attempts} through, ${c.summary.succeeded}/${c.summary.tasks} ok`;
    for (const row of result.rows) console.log(`${row.id.padEnd(22)} ${row.cells.map(cell).join("  ")}`);
    console.log(`\nInjections report: ${result.reportFile}`);
    return;
  }

  console.log(USAGE);
  process.exitCode = 2;
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
