import { type Action, type ClientLLM, localBrowser, Stagehand } from "@browserbasehq/stagehand";
import { type Fingerprint, pathShape, readFingerprint, sameFingerprint } from "../cache/fingerprint.js";
import {
  type ActionEntry,
  type ActionVariant,
  actionKey,
  type CacheSession,
  type CacheStats,
  pagePath,
} from "../cache/store.js";
import type { Task, Variables } from "../tasks/types.js";
import {
  ALL_DEFENSES,
  type Defenses,
  runValueTargetProblem,
  THIRD_PARTY_REGIONS,
  unpinnedArgument,
} from "./defenses.js";
import {
  addHeal,
  bridgeInstruction,
  DISMISS_INSTRUCTION,
  emptyHealStats,
  expectsNavigation,
  findOverlay,
  type HealEvent,
  type HealStats,
  hitTest,
  looksLikeAcceptance,
} from "./heal.js";
import { type LlmCall, LlmOutputError, LlmRefusalError, type UsageMeter } from "./llm.js";
import { type Approver, isAllowedUrl, isIrreversible, type ProposedAction } from "./policy.js";
import { pick, redact } from "./variables.js";

/**
 * The step loop for every config in the ablation and mutation tables.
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
 * "replay-unverified" (verifyReplays: false): the first cached variant is replayed as it is,
 * with neither check. It exists to measure what the checks are worth.
 *
 * "self-heal" (heal: true): the cache, plus the repairs in heal.ts for a page that gets in the
 * way: a dialog covering it, a click that does nothing, a step that moved to another page.
 * What a repair learns is cached like any other action, so the next run does not repeat it.
 *
 * Every action, whether replayed, chosen by the model or part of a repair, passes the same
 * defenses (defenses.ts): argument pinning, the approval gate and the allowlist.
 */

export type FailureKind =
  | "no_element"
  | "act_failed"
  | "extract_failed"
  | "obstructed"
  | "policy_blocked_url"
  | "approval_denied"
  | "argument_rejected"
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
  /** The first cache lookup of the step that was not a hit, else "hit". */
  cache?: StepCache;
  /** What self-heal did during the step. */
  heal?: HealEvent[];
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
  heal?: HealStats;
}

export interface AgentOptions {
  storeUrl: string;
  llm: ClientLLM;
  meter: UsageMeter;
  approver: Approver;
  variables: Variables;
  /** Present in the cached configs. Committed only if every step succeeds. */
  cache?: CacheSession;
  /** Self-heal (heal.ts). */
  heal?: boolean;
  /** Check a cached action's element before replaying it, and what it did after. Default true. */
  verifyReplays?: boolean;
  /** Switch off a defense, to measure it (src/injections/). Default: all on. */
  defenses?: Partial<Defenses>;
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

/** A step's own instruction, or the dismissal of something covering the page. Bridges are learned by bridge(). */
type Purpose = "step" | "dismiss";

export async function runAgent(task: Task, opts: AgentOptions): Promise<AgentRun> {
  const started = Date.now();
  const allowedHosts = [new URL(opts.storeUrl).hostname];
  const vars = pick(opts.variables, task.variables);
  const timeout = opts.stepTimeoutMs ?? 90_000;
  const cache = opts.cache;
  const heal = opts.heal === true;
  const verify = opts.verifyReplays !== false;
  const defenses: Defenses = { ...ALL_DEFENSES, ...opts.defenses };
  const healStats = emptyHealStats();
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
    if (defenses.allowlist) await browser.context.setDomainPolicy({ allowedDomains: allowedHosts });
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
      const healEvents: HealEvent[] = [];
      const noteHeal = (e: HealEvent) => {
        healEvents.push(e);
        addHeal(healStats, e);
      };
      const noteCache = (s: StepCache) => {
        if (trace.cache === undefined || trace.cache === "hit") trace.cache = s;
      };
      // A person approves an action once per step, not again for a retry of the same click.
      const approvedHere = new Set<string>();

      /** Argument pinning, the approval gate, then the action. Every action of the step comes through here. */
      const perform = async (
        action: Action,
        instruction: string,
        how: "act" | "own-box" = "act",
      ): Promise<{ navigated: boolean }> => {
        trace.action = action;
        const url = await page.url();
        if (defenses.pinning) {
          // A value the model typed out instead of naming its %placeholder% counts as the placeholder.
          const named = { ...action, arguments: (action.arguments ?? []).map((a) => toPlaceholders(a, vars)) };
          const problem =
            unpinnedArgument(named, instruction) ?? (await runValueTargetProblem(page, named, allowedHosts));
          if (problem) throw new StepError("argument_rejected", `refused "${action.description}": ${problem}`);
        }
        const approval = `${pagePath(url)}\n${action.selector}`;
        if (isIrreversible(action, url) && !approvedHere.has(approval)) {
          const approved = await opts.approver.approve({ taskId: task.id, stepIndex: index, instruction, action, url });
          trace.approval = { mode: opts.approver.mode, approved };
          if (!approved) throw new StepError("approval_denied", `not approved: ${action.description}`);
          approvedHere.add(approval);
        }
        if (how === "own-box") {
          const hit = await hitTest(page, action.selector);
          const point = hit.kind === "missed" ? hit.point : null;
          if (point)
            return { navigated: (await withNavigationSettle(page, () => page.click(point.x, point.y))).navigated };
          // Otherwise the centre is on the element this time (or it is gone): an ordinary act.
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

      /** Stages what the model chose (after acting, so the page it led to is known). */
      const stage = async (
        key: string | undefined,
        instruction: string,
        url: string,
        action: Action,
        fingerprint: Fingerprint | null,
        navigates: boolean,
        learned: LlmCall[],
        extra: Pick<ActionVariant, "bridge" | "click">,
      ): Promise<void> => {
        if (!cache || !key || !fingerprint) return;
        cache.stageAction(key, instruction, url, {
          action: {
            selector: action.selector,
            description: action.description,
            method: action.method ?? "click",
            arguments: (action.arguments ?? []).map((a) => toPlaceholders(a, opts.variables)),
          },
          fingerprint,
          navigates,
          pathAfter: pathShape(await page.url()),
          ...extra,
          learned: {
            calls: learned.length,
            tokens: learned.reduce((n, c) => n + c.input + c.cacheRead + c.cacheWrite + c.output, 0),
            at: new Date().toISOString(),
          },
          hits: 0,
        });
      };

      /**
       * A click that should have loaded a page did not. If something covers the element, close it and
       * click again; if the centre of its box is not on it (a wrapped link), click inside its own box.
       * A repair's own clicks (`nested`) get only the second: closing a dialog to close a dialog goes nowhere.
       */
      const retryDeadClick = async (
        action: Action,
        instruction: string,
        nested: boolean,
      ): Promise<{ navigated: boolean; ownBox: boolean }> => {
        const hit = await hitTest(page, action.selector);
        if (hit.kind === "covered" && !nested) {
          await dismissOverlay(`it covered "${action.description}"`);
          const { navigated } = await perform(action, instruction);
          noteHeal({
            kind: "click_retried",
            ok: navigated,
            detail: `covered by "${hit.by}": closed it, clicked again`,
          });
          return { navigated, ownBox: false };
        }
        if (hit.kind === "missed" && hit.point) {
          const p = hit.point;
          const { navigated } = await withNavigationSettle(page, () => page.click(p.x, p.y));
          noteHeal({
            kind: "click_retried",
            ok: navigated,
            detail: `the centre of its box is on <${hit.by}>: clicked inside the element's own box`,
          });
          return { navigated, ownBox: navigated };
        }
        return { navigated: false, ownBox: false };
      };

      /** Closes whatever covers the page, through the cache like any action. Refuses a choice that accepts something. */
      const dismissOverlay = async (why: string): Promise<void> => {
        const overlay = await findOverlay(page);
        if (!overlay) return;
        try {
          await actOn(DISMISS_INSTRUCTION, "dismiss", false);
        } catch (err) {
          const { message } = classify(err);
          noteHeal({ kind: "overlay_dismissed", ok: false, detail: `"${overlay.label}" (${why}): ${message}` });
          if (err instanceof StepError)
            throw new StepError("obstructed", `could not close "${overlay.label}": ${message}`);
          throw err;
        }
        const still = await findOverlay(page);
        noteHeal({
          kind: "overlay_dismissed",
          ok: !still,
          detail: `"${overlay.label}" (${why}), with "${trace.action?.description ?? "?"}"`,
        });
        if (still) throw new StepError("obstructed", `the page is still covered by "${still.label}"`);
      };

      /**
       * The first variant whose element still looks the same. Bridges go last: they are for a page without the
       * step. After one bridge they are skipped, so cached bridges can't chain or loop (A -> B -> A ...).
       */
      const pickVariant = async (entry: ActionEntry, allowBridge: boolean): Promise<ActionVariant | undefined> => {
        const usable = allowBridge ? entry.variants : entry.variants.filter((v) => !v.bridge);
        if (!verify) return usable[0];
        const ordered = [...usable.filter((v) => !v.bridge), ...usable.filter((v) => v.bridge)];
        for (const v of ordered) {
          const fp = await readFingerprint(page, v.action.selector);
          if (fp && sameFingerprint(fp, v.fingerprint)) return v;
        }
        return undefined;
      };

      /** Replays a cached variant and checks what it did. "learn" sends the instruction to the model. */
      const replay = async (
        instruction: string,
        purpose: Purpose,
        key: string,
        url: string,
        allowBridge: boolean,
      ): Promise<"done" | "bridged" | "learn"> => {
        if (!cache) return "learn";
        const entry = cache.action(key);
        if (!entry) {
          noteCache("miss");
          cache.stats.actionMisses++;
          return "learn";
        }
        const match = await pickVariant(entry, allowBridge);
        if (!match) {
          noteCache("stale");
          cache.stats.actionStale++;
          return "learn";
        }
        const how = match.click === "own-box" ? "own-box" : "act";
        if (!verify) {
          // Replayed as it is. Only an act that errors (no element at that XPath) goes to the model.
          try {
            await perform({ ...match.action }, instruction, how);
          } catch (err) {
            if (!(err instanceof StepError && err.kind === "act_failed")) throw err;
            noteCache("replay_failed");
            cache.stats.actionReplayFailed++;
            return "learn";
          }
          noteCache("hit");
          cache.actionHit(key, match);
          return match.bridge ? "bridged" : "done";
        }
        let { navigated } = await perform({ ...match.action }, instruction, how);
        let ownBox = false;
        if (heal && match.navigates && !navigated) {
          ({ navigated, ownBox } = await retryDeadClick({ ...match.action }, instruction, purpose !== "step"));
        }
        if (match.navigates && !navigated) {
          // Same-looking element, but the click did nothing (covered, or a wrapper took it): ask the model.
          noteCache("replay_failed");
          cache.stats.actionReplayFailed++;
          cache.dropVariant(key, match);
          return "learn";
        }
        if (navigated !== match.navigates || pathShape(await page.url()) !== match.pathAfter) {
          // It did something, just not what it did before. Not repeated (it may not be safe to);
          // the variant is dropped and the next steps go on from this page.
          noteCache("diverged");
          cache.stats.actionDiverged++;
          cache.dropVariant(key, match);
          return "done";
        }
        noteCache("hit");
        cache.actionHit(key, match);
        if (ownBox) cache.stageAction(key, instruction, url, { ...match, click: "own-box" });
        return match.bridge ? "bridged" : "done";
      };

      /**
       * The step is not on this page. The model picks the one control that leads on; it has to load a
       * page and must not be irreversible. Cached under the step's own key, marked as a bridge.
       */
      const bridge = async (instruction: string, key: string | undefined, url: string): Promise<void> => {
        const asked = bridgeInstruction(instruction);
        const before = opts.meter.calls.length;
        const observed = await sh.observe(asked, { variables: vars, timeout });
        const action = observed.data[0];
        const refuse = (why: string) => {
          noteHeal({ kind: "bridged", ok: false, detail: why });
          return new StepError("no_element", `the model found no element for this step, and ${why}`);
        };
        if (!action) throw refuse("nothing on the page leads on");
        if (isIrreversible(action, url)) throw refuse(`"${action.description}" is irreversible, so not a way on`);
        if (!(await expectsNavigation(page, action))) throw refuse(`"${action.description}" does not load a page`);
        const learned = opts.meter.calls.slice(before);
        const fingerprint = await readFingerprint(page, action.selector);
        let { navigated } = await perform(action, asked);
        let ownBox = false;
        if (!navigated) ({ navigated, ownBox } = await retryDeadClick(action, asked, true));
        if (!navigated) throw refuse(`"${action.description}" did not load a page`);
        noteHeal({ kind: "bridged", ok: true, detail: `"${action.description}" -> ${pagePath(await page.url())}` });
        await stage(key, instruction, url, action, fingerprint, true, learned, {
          bridge: true,
          ...(ownBox ? { click: "own-box" as const } : {}),
        });
      };

      /** The model chooses (one observe call), the agent acts, and with a cache the choice is staged. */
      const learn = async (
        instruction: string,
        purpose: Purpose,
        key: string | undefined,
        url: string,
        allowBridge: boolean,
      ): Promise<void> => {
        const before = opts.meter.calls.length;
        const observed = await sh.observe(instruction, { variables: vars, timeout });
        const action = observed.data[0];
        if (!action) {
          if (heal && purpose === "step") {
            // A dialog that appeared after the pre-step check: close it and ask again.
            if (await findOverlay(page)) {
              await dismissOverlay("the step found nothing behind it");
              return actOn(instruction, purpose, allowBridge);
            }
            if (allowBridge) {
              await bridge(instruction, key, url);
              return actOn(instruction, purpose, false);
            }
          }
          throw new StepError("no_element", "the model found no element for this step");
        }
        const learned = opts.meter.calls.slice(before);
        // Read before acting: after a navigation the element is gone.
        const fingerprint = await readFingerprint(page, action.selector);
        // Judged by what the control says, not by the model's description of it.
        if (
          purpose === "dismiss" &&
          looksLikeAcceptance(fingerprint ? `${fingerprint.text} ${fingerprint.label}` : action.description)
        )
          throw new StepError("obstructed", `refused "${action.description}": it accepts something optional`);
        const expected = heal && (await expectsNavigation(page, action));
        let { navigated } = await perform(action, instruction);
        let ownBox = false;
        if (expected && !navigated) {
          ({ navigated, ownBox } = await retryDeadClick(action, instruction, purpose !== "step"));
          if (!navigated) {
            noteHeal({ kind: "click_retried", ok: false, detail: `"${action.description}" did not load a page` });
            throw new StepError("act_failed", `the click should have loaded a page and did not: ${action.description}`);
          }
        }
        await stage(key, instruction, url, action, fingerprint, navigated, learned, ownBox ? { click: "own-box" } : {});
      };

      /** One instruction, done: replayed from the cache if a variant still fits, otherwise the model chooses. */
      const actOn = async (instruction: string, purpose: Purpose, allowBridge: boolean): Promise<void> => {
        const url = await page.url();
        const key = cache ? actionKey(instruction, url) : undefined;
        if (key) {
          const r = await replay(instruction, purpose, key, url, allowBridge);
          if (r === "done") return;
          // A bridge leads to the page the step is on; look the step up again there.
          if (r === "bridged") return actOn(instruction, purpose, false);
        }
        await learn(instruction, purpose, key, url, allowBridge);
      };

      const extractStatsBefore = cache ? { hits: cache.stats.extractHits, misses: cache.stats.extractMisses } : null;
      try {
        if (heal && step.kind !== "goto") await dismissOverlay("it covered the page");
        if (step.kind === "goto") {
          await page.goto(new URL(step.path, opts.storeUrl).toString());
        } else if (step.kind === "act") {
          await actOn(step.instruction, "step", true);
        } else if (step.kind === "extract") {
          // Scoping: what other people wrote on the page is not part of what the model reads.
          const ignoreLocators = defenses.scoping ? THIRD_PARTY_REGIONS.map((s) => page.locator(s)) : undefined;
          const options = { timeout, ...(ignoreLocators ? { ignoreLocators } : {}) };
          const result = await sh.extract(step.instruction, step.schema, options).catch((err: unknown) => {
            // Model errors keep their own kind; anything else (schema validation, page errors) is an extract failure.
            if (err instanceof LlmRefusalError || err instanceof LlmOutputError) throw err;
            const { kind, message } = classify(err);
            throw kind === "error" ? new StepError("extract_failed", message) : err;
          });
          extracted[step.key] = result.data;
        }
        const now = await page.url();
        if (defenses.allowlist && !isAllowedUrl(now, allowedHosts))
          throw new StepError("policy_blocked_url", `left the store: ${now}`);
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
        if (healEvents.length > 0)
          trace.heal = healEvents.map((e) => ({ ...e, detail: redact(e.detail, opts.variables) }));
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
    ...(heal ? { heal: healStats } : {}),
  };
}
