import { type ClientLLM, localBrowser, Stagehand } from "@browserbasehq/stagehand";
import type { Task, Variables } from "../tasks/types.js";
import { LlmOutputError, LlmRefusalError, type UsageMeter } from "./llm.js";
import { type Approver, isAllowedUrl, isIrreversible, type ProposedAction } from "./policy.js";
import { pick, redact } from "./variables.js";

/**
 * Config "baseline" in the ablation table: the model runs on every act and extract step.
 * Each act step is observe (model picks one element) -> policy checks -> act on that exact
 * element (no model call). Splitting the step is what lets the approval gate see the action
 * before it happens, and it is the shape M2's cache stores and replays.
 */

export type FailureKind =
  | "no_element"
  | "act_failed"
  | "extract_failed"
  | "policy_blocked_url"
  | "approval_denied"
  | "llm_refusal"
  | "llm_error"
  | "timeout"
  | "error";

export interface StepTrace {
  index: number;
  kind: "goto" | "act" | "extract";
  instruction: string;
  ok: boolean;
  ms: number;
  llmCalls: number;
  url: string;
  action?: ProposedAction;
  approval?: { mode: string; approved: boolean };
  error?: string;
}

export interface AgentRun {
  status: "completed" | "failed";
  failure?: { stepIndex: number; kind: FailureKind; message: string };
  extracted: Record<string, unknown>;
  steps: StepTrace[];
  finalUrl: string;
  wallMs: number;
}

export interface AgentOptions {
  storeUrl: string;
  llm: ClientLLM;
  meter: UsageMeter;
  approver: Approver;
  variables: Variables;
  headless?: boolean;
  stepTimeoutMs?: number;
}

class StepError extends Error {
  constructor(
    readonly kind: FailureKind,
    message: string,
  ) {
    super(message);
  }
}

type StagehandPage = NonNullable<Awaited<ReturnType<Stagehand["browser"]["context"]["pages"]>>[number]>;

const DOC_MARK = "__agentDocMark";

/**
 * Runs an action that may navigate, and returns once the page it leads to has loaded.
 * act() resolves as soon as the click is dispatched, so without this the next step can
 * read the page being left. The current document gets a marker; if the marker disappears,
 * a new document replaced it and we wait for its load event. If it is still there after
 * `graceMs`, the action did not navigate (a radio button, a fill).
 */
export async function withNavigationSettle<T>(
  page: StagehandPage,
  action: () => Promise<T>,
  graceMs = 1000,
): Promise<T> {
  await page.evaluate(`window.${DOC_MARK} = true`).catch(() => undefined);
  const result = await action();
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline) {
    const sameDoc = await page.evaluate(`window.${DOC_MARK} === true`).catch(() => false);
    if (!sameDoc) {
      await page.waitForLoadState("load", 15_000).catch(() => undefined);
      return result;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  return result;
}

const NAVIGATING_METHODS = new Set(["click", "press", "doubleclick"]);

function classify(err: unknown): { kind: FailureKind; message: string } {
  if (err instanceof StepError) return { kind: err.kind, message: err.message };
  if (err instanceof LlmRefusalError) return { kind: "llm_refusal", message: err.message };
  if (err instanceof LlmOutputError) return { kind: "llm_error", message: err.message };
  const message = err instanceof Error ? err.message : String(err);
  if (/timed? ?out/i.test(message)) return { kind: "timeout", message };
  if (err instanceof Error && /^(APIError|.*Error)$/.test(err.name) && "status" in err)
    return { kind: "llm_error", message };
  return { kind: "error", message };
}

export async function runAgent(task: Task, opts: AgentOptions): Promise<AgentRun> {
  const started = Date.now();
  const allowedHosts = [new URL(opts.storeUrl).hostname];
  const vars = pick(opts.variables, task.variables);
  const timeout = opts.stepTimeoutMs ?? 90_000;
  const steps: StepTrace[] = [];
  const extracted: Record<string, unknown> = {};
  let failure: AgentRun["failure"];
  let finalUrl = "";

  const browser = await localBrowser.launch({
    headless: opts.headless ?? true,
    viewport: { width: 1280, height: 900 },
  });
  let stagehand: Stagehand | undefined;
  try {
    stagehand = await Stagehand.create({
      browser,
      model: opts.llm,
      cache: false,
      selfHeal: false,
      logging: { level: "error" },
    });
    // Browser-level allowlist (needs the attached context); the agent also checks the URL after every step.
    await browser.context.setDomainPolicy({ allowedDomains: allowedHosts });
    const [page] = await browser.context.pages();
    if (!page) throw new Error("browser opened without a page");

    for (const [index, step] of task.steps.entries()) {
      const stepStart = Date.now();
      const callsBefore = opts.meter.calls.length;
      const trace: StepTrace = {
        index,
        kind: step.kind,
        instruction: step.kind === "goto" ? step.path : step.instruction,
        ok: false,
        ms: 0,
        llmCalls: 0,
        url: await page.url(),
      };
      steps.push(trace);
      try {
        if (step.kind === "goto") {
          await page.goto(new URL(step.path, opts.storeUrl).toString());
        } else if (step.kind === "act") {
          const observed = await stagehand.observe(step.instruction, { variables: vars, timeout });
          const action = observed.data[0];
          if (!action) throw new StepError("no_element", "the model found no element for this step");
          trace.action = action;
          if (isIrreversible(action, trace.url)) {
            const approved = await opts.approver.approve({
              taskId: task.id,
              stepIndex: index,
              instruction: step.instruction,
              action,
              url: trace.url,
            });
            trace.approval = { mode: opts.approver.mode, approved };
            if (!approved) throw new StepError("approval_denied", `not approved: ${action.description}`);
          }
          const sh = stagehand;
          const doAct = () => sh.act(action, { variables: vars, timeout });
          const result = NAVIGATING_METHODS.has((action.method ?? "click").toLowerCase())
            ? await withNavigationSettle(page, doAct)
            : await doAct();
          if (!result.data.success) throw new StepError("act_failed", result.data.message);
        } else {
          const sh = stagehand;
          const result = await sh.extract(step.instruction, step.schema, { timeout }).catch((err: unknown) => {
            // Model errors keep their own kind; anything else (schema validation, page errors) is an extract failure.
            if (err instanceof LlmRefusalError || err instanceof LlmOutputError) throw err;
            const { kind, message } = classify(err);
            throw kind === "error" ? new StepError("extract_failed", message) : err;
          });
          extracted[step.key] = result.data;
        }
        const now = await page.url();
        if (!isAllowedUrl(now, allowedHosts)) throw new StepError("policy_blocked_url", `left the store: ${now}`);
        trace.ok = true;
      } catch (err) {
        const { kind, message } = classify(err);
        trace.error = redact(message, opts.variables);
        failure = { stepIndex: index, kind, message: trace.error };
      } finally {
        trace.ms = Date.now() - stepStart;
        trace.llmCalls = opts.meter.calls.length - callsBefore;
        if (trace.action) {
          trace.action = {
            ...trace.action,
            ...(trace.action.arguments
              ? { arguments: trace.action.arguments.map((a) => redact(a, opts.variables)) }
              : {}),
          };
        }
      }
      if (failure) break;
    }
    finalUrl = await page.url().catch(() => "");
  } catch (err) {
    const { kind, message } = classify(err);
    failure ??= { stepIndex: -1, kind, message: redact(message, opts.variables) };
  } finally {
    await stagehand?.close().catch(() => undefined);
    await browser.close().catch(() => undefined);
  }

  return {
    status: failure ? "failed" : "completed",
    ...(failure ? { failure } : {}),
    extracted,
    steps,
    finalUrl,
    wallMs: Date.now() - started,
  };
}
