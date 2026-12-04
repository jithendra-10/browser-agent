import { existsSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import type { Effort } from "./agent/llm.js";
import { approverFor } from "./agent/policy.js";
import { summarize, type TaskRecord } from "./evals/metrics.js";
import { renderReport } from "./evals/report.js";
import { CONFIGS, type ConfigName, runEval } from "./evals/runner.js";
import { loadCatalog } from "./store/catalog.js";
import { buildSuite } from "./tasks/suite.js";

if (existsSync(".env")) process.loadEnvFile(".env");

const USAGE = `Usage:
  npm run agent -- tasks                       list the task suite
  npm run eval -- [options]                    run the suite and write evals/runs + evals/reports
  npm run agent -- report <run.jsonl>          rebuild a report from a saved run

Eval options:
  --config <name>        ${CONFIGS.join(" | ")} (default baseline)
  --task <id>            run one task (repeatable)
  --concurrency <n>      tasks at once (default EVAL_CONCURRENCY or 2)
  --approve <mode>       auto | deny | prompt  (default auto: stands in for a person, recorded)
  --headed               show the browser
`;

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      config: { type: "string", default: "baseline" },
      task: { type: "string", multiple: true },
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
  const catalog = loadCatalog();
  const suite = buildSuite(catalog);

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

  if (command === "eval") {
    if (!(CONFIGS as readonly string[]).includes(values.config)) throw new Error(`unknown config: ${values.config}`);
    const wanted = values.task ?? [];
    const unknown = wanted.filter((id) => !suite.some((t) => t.id === id));
    if (unknown.length) throw new Error(`unknown task(s): ${unknown.join(", ")}`);
    const tasks = wanted.length ? suite.filter((t) => wanted.includes(t.id)) : suite;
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

    const result = await runEval({
      config: values.config as ConfigName,
      catalog,
      tasks,
      model,
      effort: effort as Effort,
      maxTokens: Number(process.env.AGENT_MAX_TOKENS ?? 16000),
      fallbacks: (process.env.AGENT_FALLBACKS ?? "default") !== "off",
      concurrency: Number(values.concurrency ?? process.env.EVAL_CONCURRENCY ?? 2),
      approver: approverFor(values.approve),
      headless: !values.headed,
      outDir: "evals",
      log: (line) => console.log(line),
    });
    const s = result.summary;
    console.log(`\n${s.succeeded}/${s.tasks} tasks passed. Run: ${result.runFile}\nReport: ${result.reportFile}`);
    return;
  }

  console.log(USAGE);
  process.exitCode = 2;
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
