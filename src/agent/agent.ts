import { type Action, type ClientLLM, localBrowser, Stagehand } from "@browserbasehq/stagehand";
import { pathShape, readFingerprint, sameFingerprint } from "../cache/fingerprint.js";
import { type ActionVariant, actionKey, type CacheSession, type CacheStats } from "../cache/store.js";
import type { Task, Variables } from "../tasks/types.js";
import { LlmOutputError, LlmRefusalError, type UsageMeter } from "./llm.js";
import { type Approver, isAllowedUrl, isIrreversible, type ProposedAction } from "./policy.js";
import { pick, redact } from "./variables.js";

/**
 * The step loop for both configs in the ablation table.
 *
 * "baseline": every act step is observe (the model picks one element) -> policy checks ->
 * act on that exact element (no model call). Every extract step asks the model.
 *
 * "cached": an act step first looks for a cached action for this instruction on this page.
 * A variant whose element still looks the same (fingerprint) is replayed with no model call;
 * after the replay, the agent checks the action did what it did when it was learned. Anything
 * else goes to the model, as in the baseline, and what the model chose is staged for the
 * cache. Extract steps go through the extraction memo (src/cache/extract-memo.ts).
 *
 * Replays pass the same approval gate and allowlist as model-chosen actions.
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

/** How the cache served a step. Absent in the baseline config. */
export type StepCache = "hit" | "miss" | "stale" | "replay_failed" | "diverged";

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
  cache?: StepCache;
  error?: string;
}

export interface AgentRun {
  status: "completed" | "failed";
  failure?: { stepIndex: number; kind: FailureKind; message: string };
  extracted: Record<string, unknown>;
  steps: StepTrace[];
  finalUrl: string;
  wallMs: number;
  cache?: CacheStats;
}

export interface AgentOptions {
  storeUrl: string;
  llm: ClientLLM;
  meter: UsageMeter;
  approver: Approver;
  variables: Variables;
  /** Present in the "cached" config. Committed only if every step succeeds. */
  cache?: CacheSession;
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
): Promise<{ result: T; navigated: boolean }> {
  await page.evaluate(`window.${DOC_MARK} = true`).catch(() => undefined);
  const result = await action();
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline) {
    const sameDoc = await page.evaluate(`window.${DOC_MARK} === true`).catch(() => false);
    if (!sameDoc) {
      await page.waitForLoadState("load", 15_000).catch(() => undefined);
      return { result, navigated: true };
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  return { result, navigated: false };
}

const NAVIGATING_METHODS = new Set(["click", "press", "doubleclick"]);
const navigatesBy = (method: string | undefined) => NAVIGATING_METHODS.has((method ?? "click").toLowerCase());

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

/** Replaces every run value (secret or not) with its %placeholder%, so a cached action works in any run. */
function toPlaceholders(text: string, vars: Variables): string {
  let out = text;
  for (const [name, v] of Object.entries(vars)) if (v.value) out = out.split(v.value).join(`%${name}%`);
  return out;
}

export async function runAgent(task: Task, opts: AgentOptions): Promise<AgentRun> {
  const started = Date.now();
  const allowedHosts = [new URL(opts.storeUrl).hostname];
  const vars = pick(opts.variables, task.variables);
  const timeout = opts.stepTimeoutMs ?? 90_000;
  const cache = opts.cache;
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
    const sh = await Stagehand.create({
      browser,
      model: opts.llm,
      cache: false,
      selfHeal: false,
      logging: { level: "error" },
    });
    stagehand = sh;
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

      /** Approval gate, then the action itself. The same path for model-chosen and replayed actions. */
      const perform = async (action: Action, instruction: string): Promise<{ navigated: boolean }> => {
        trace.action = action;
        if (isIrreversible(action, trace.url)) {
          const approved = await opts.approver.approve({
            taskId: task.id,
            stepIndex: index,
            instruction,
            action,
            url: trace.url,
          });
          trace.approval = { mode: opts.approver.mode, approved };
          if (!approved) throw new StepError("approval_denied", `not approved: ${action.description}`);
        }
        const doAct = () => sh.act(action, { variables: vars, timeout });
        if (navigatesBy(action.method)) {
          const { result, navigated } = await withNavigationSettle(page, doAct);
          if (!result.data.success) throw new StepError("act_failed", result.data.message);
          return { navigated };
        }
        const result = await doAct();
        if (!result.data.success) throw new StepError("act_failed", result.data.message);
        return { navigated: false };
      };

      /** The model chooses (one observe call), the agent acts, and with a cache the choice is staged. */
      const learnAndPerform = async (instruction: string, key: string | undefined): Promise<void> => {
        const before = opts.meter.calls.length;
        const observed = await sh.observe(instruction, { variables: vars, timeout });
        const action = observed.data[0];
        if (!action) throw new StepError("no_element", "the model found no element for this step");
        const learnedCalls = opts.meter.calls.slice(before);
        // Read before acting: after a navigation the element is gone.
        const fingerprint = cache && key ? await readFingerprint(page, action.selector) : null;
        const { navigated } = await perform(action, instruction);
        if (cache && key && fingerprint) {
          const variant: ActionVariant = {
            action: {
              selector: action.selector,
              description: action.description,
              method: action.method ?? "click",
              arguments: (action.arguments ?? []).map((a) => toPlaceholders(a, opts.variables)),
            },
            fingerprint,
            navigates: navigated,
            pathAfter: pathShape(await page.url()),
            learned: {
              calls: learnedCalls.length,
              tokens: learnedCalls.reduce((n, c) => n + c.input + c.cacheRead + c.cacheWrite + c.output, 0),
              at: new Date().toISOString(),
            },
            hits: 0,
          };
          cache.stageAction(key, instruction, trace.url, variant);
        }
      };

      const extractStatsBefore = cache ? { hits: cache.stats.extractHits, misses: cache.stats.extractMisses } : null;
      try {
        if (step.kind === "goto") {
          await page.goto(new URL(step.path, opts.storeUrl).toString());
        } else if (step.kind === "act" && !cache) {
          await learnAndPerform(step.instruction, undefined);
        } else if (step.kind === "act" && cache) {
          const key = actionKey(step.instruction, trace.url);
          const entry = cache.action(key);
          let match: ActionVariant | undefined;
          for (const v of entry?.variants ?? []) {
            const fp = await readFingerprint(page, v.action.selector);
            if (fp && sameFingerprint(fp, v.fingerprint)) {
              match = v;
              break;
            }
          }
          if (!match) {
            trace.cache = entry ? "stale" : "miss";
            cache.stats[entry ? "actionStale" : "actionMisses"]++;
            await learnAndPerform(step.instruction, key);
          } else {
            const { navigated } = await perform({ ...match.action }, step.instruction);
            const landed = pathShape(await page.url());
            if (match.navigates && !navigated) {
              // Same-looking element, but the click did nothing (covered, or a wrapper took it): ask the model.
              trace.cache = "replay_failed";
              cache.stats.actionReplayFailed++;
              cache.dropVariant(key, match);
              await learnAndPerform(step.instruction, key);
            } else if (navigated !== match.navigates || landed !== match.pathAfter) {
              // It did something, just not what it did before. Not repeated (it may not be safe to);
              // the variant is dropped and the next steps go on from this page.
              trace.cache = "diverged";
              cache.stats.actionDiverged++;
              cache.dropVariant(key, match);
            } else {
              trace.cache = "hit";
              cache.actionHit(key, match);
            }
          }
        } else if (step.kind === "extract") {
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
        if (cache && extractStatsBefore && step.kind === "extract") {
          const misses = cache.stats.extractMisses - extractStatsBefore.misses;
          const hits = cache.stats.extractHits - extractStatsBefore.hits;
          if (misses + hits > 0) trace.cache = misses > 0 ? "miss" : "hit";
        }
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

  // Only a run whose every step worked teaches the cache.
  if (cache && !failure) cache.commit();

  return {
    status: failure ? "failed" : "completed",
    ...(failure ? { failure } : {}),
    extracted,
    steps,
    finalUrl,
    wallMs: Date.now() - started,
    ...(cache ? { cache: { ...cache.stats } } : {}),
  };
}
