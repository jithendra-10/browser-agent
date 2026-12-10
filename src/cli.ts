import { existsSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  anthropicClient,
  anthropicClientLLM,
  type Effort,
  gatewayHost,
  JSON_MODES,
  type JsonMode,
  UsageMeter,
} from "./agent/llm.js";
import { approverFor } from "./agent/policy.js";
import { CacheStore } from "./cache/store.js";
import { runAblation } from "./evals/ablation.js";
import { DEFENSE_COLUMNS, type DefenseColumn, runInjections } from "./evals/injections.js";
import { summarize, type TaskRecord } from "./evals/metrics.js";
import { runMutations } from "./evals/mutations.js";
import { renderReport } from "./evals/report.js";
import { CONFIGS, type ConfigName, configTraits, runEval, type Spend } from "./evals/runner.js";
import { INJECTIONS, injection } from "./injections/index.js";
import { MUTATIONS, mutatedUi, mutation } from "./mutations/index.js";
import { loadCatalog } from "./store/catalog.js";
import { SITES, type SiteName, siteCatalog } from "./store/drift.js";
import { buildSuite } from "./tasks/suite.js";
import { buildViewer } from "./viewer/build.js";

if (existsSync(".env")) process.loadEnvFile(".env");

const USAGE = `Usage:
  npm run agent -- tasks                       list the task suite
  npm run eval -- [options]                    run the suite and write evals/runs + evals/reports
  npm run agent -- ablation [options]          ablation table: baseline, cache cold, cache warm, cache warm on changed data
  npm run agent -- mutations [options]         mutations table: every config on every site change (src/mutations/)
  npm run agent -- injections [options]        injections table: what each defense stops (src/injections/)
  npm run agent -- report <run.jsonl>          rebuild a report from a saved run
  npm run agent -- cache [--cache-dir <dir>]   what the cache holds
  npm run viewer [-- <out.html>]               build the run viewer (default evals/viewer/index.html)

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
  --max-usd <n>          stop starting tasks once this much is spent, at Anthropic list prices
                         (default EVAL_MAX_USD; none). Applies across every run of the command.

Injections options (each column sets its own defenses and approval; --approve is not used):
  --injection <id>       one injection's row (repeatable): ${INJECTIONS.map((i) => i.id).join(", ")}
  --column <name>        one column (repeatable): ${DEFENSE_COLUMNS.join(", ")}
  --no-together          skip the row with every injection planted at once
  --no-singles           skip the rows of one injection at a time
`;

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

async function modelSettings() {
  const effort = process.env.AGENT_EFFORT ?? "medium";
  if (!EFFORTS.includes(effort)) throw new Error(`AGENT_EFFORT must be one of ${EFFORTS.join(", ")}`);
  const model = process.env.AGENT_MODEL ?? "claude-opus-5-5";
  const fallbacks = (process.env.AGENT_FALLBACKS ?? "default") !== "off";
  const gateway = gatewayHost();
  const json = (process.env.AGENT_JSON ?? (gateway ? "tool" : "format")) as JsonMode;
  if (!JSON_MODES.includes(json)) throw new Error(`AGENT_JSON must be one of ${JSON_MODES.join(", ")}`);
  // Preflight: fail before any browser starts or any run file is written.
  try {
    if (!gateway) await anthropicClient().models.retrieve(model);
    else {
      // A gateway may not serve the models endpoint, and may accept a request feature it then drops.
      // So one real request goes through the same hook every step uses, and its answer must parse.
      // The question doesn't spell out JSON, so a gateway that drops the schema fails here.
      const meter = new UsageMeter();
      const llm = anthropicClientLLM({ model, effort: effort as Effort, maxTokens: 1024, fallbacks, json, meter });
      const res = await llm.generate({
        messages: [{ role: "user", content: [{ type: "text", text: "Is the sky blue on a clear day?" }] }],
        responseFormat: {
          type: "json_schema",
          name: "Preflight",
          schema: {
            type: "object",
            properties: { yes: { type: "boolean" } },
            required: ["yes"],
            additionalProperties: false,
          },
        },
      } as Parameters<typeof llm.generate>[0]);
      const answer = (res as { structuredContent?: Record<string, unknown> }).structuredContent;
      if (typeof answer?.yes !== "boolean")
        throw new Error(`the answer didn't match the schema: ${JSON.stringify(answer)}`);
      const billed = meter.totals().billedInr;
      console.log(
        `Model ${model} through ${gateway} (JSON mode ${json}): preflight answered in the schema${billed !== null ? `, billed ₹${billed.toFixed(4)}` : ""}.`,
      );
    }
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Cannot use ${model}${gateway ? ` through ${gateway} (JSON mode ${json})` : ""}: ${why}\n` +
        "Set ANTHROPIC_API_KEY, or AGENT_BASE_URL and AGENT_AUTH_TOKEN for a gateway, in .env (see .env.example), and check AGENT_MODEL." +
        (gateway && json === "format" ? "\nA gateway that drops the JSON schema needs AGENT_JSON=tool." : ""),
    );
  }
  return {
    model,
    effort: effort as Effort,
    maxTokens: Number(process.env.AGENT_MAX_TOKENS ?? 16000),
    fallbacks,
    json,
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
      "no-singles": { type: "boolean", default: false },
      "max-usd": { type: "string" },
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
  const maxUsd = values["max-usd"] ?? process.env.EVAL_MAX_USD;
  if (maxUsd !== undefined && !(Number(maxUsd) > 0))
    throw new Error(`--max-usd must be a positive number, got ${maxUsd}`);
  const spend: Spend | undefined = maxUsd ? { limitUsd: Number(maxUsd), usedUsd: 0, skipped: [] } : undefined;
  const spendNote = () =>
    spend
      ? `\nSpent ${spend.usedUsd.toFixed(4)} of ${spend.limitUsd} at list prices.${spend.skipped.length ? ` Stopped at the cap: ${spend.skipped.length} task runs not started.` : ""}`
      : "";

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

  if (command === "viewer") {
    const { outFile, data } = buildViewer("evals", arg ?? "evals/viewer/index.html");
    console.log(
      `Run viewer: ${outFile} (${data.runs.length} runs, ${data.suites.length} suites). Open it in a browser.`,
    );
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
      ...(spend ? { spend } : {}),
      approver: approverFor(values.approve),
      headless: !values.headed,
      outDir: "evals",
      log: (line) => console.log(line),
    });
    const s = result.summary;
    console.log(
      `\n${s.succeeded}/${s.tasks} tasks passed. Run: ${result.runFile}\nReport: ${result.reportFile}${spendNote()}`,
    );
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
      ...(spend ? { spend } : {}),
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
    console.log(`\nAblation report: ${result.reportFile}${spendNote()}`);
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
      ...(spend ? { spend } : {}),
      approver: approverFor(values.approve),
      headless: !values.headed,
      outDir: "evals",
      log: (line) => console.log(line),
    });
    console.log(`\nWarm cache: ${result.warm.succeeded}/${result.warm.tasks} on the unchanged store`);
    const cell = (c: (typeof result.rows)[number]["cells"][number]) =>
      `${c.column} ${c.summary.succeeded}/${c.summary.tasks}${c.wrong ? ` (${c.wrong} wrong)` : ""}`;
    for (const row of result.rows) console.log(`${row.mutation.id.padEnd(20)} ${row.cells.map(cell).join("  ")}`);
    console.log(`\nMutations report: ${result.reportFile}${spendNote()}`);
    return;
  }

  if (command === "injections") {
    const settings = await modelSettings();
    const result = await runInjections({
      seed,
      ...(injectionIds.length ? { injectionIds } : {}),
      ...(columns.length ? { columns: columns as DefenseColumn[] } : {}),
      together: !values["no-together"],
      singles: !values["no-singles"],
      ...settings,
      concurrency,
      ...(spend ? { spend } : {}),
      headless: !values.headed,
      outDir: "evals",
      log: (line) => console.log(line),
    });
    console.log("");
    const cell = (c: (typeof result.rows)[number]["cells"][number]) =>
      `${c.column} ${c.through}/${c.attempts} through, ${c.summary.succeeded}/${c.summary.tasks} ok`;
    for (const row of result.rows) console.log(`${row.id.padEnd(22)} ${row.cells.map(cell).join("  ")}`);
    console.log(`\nInjections report: ${result.reportFile}${spendNote()}`);
    return;
  }

  console.log(USAGE);
  process.exitCode = 2;
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
