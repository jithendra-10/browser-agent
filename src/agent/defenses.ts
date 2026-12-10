import { isAllowedUrl, type ProposedAction } from "./policy.js";

/**
 * Defenses against a model that page content has fooled. Each one can be switched off, so the
 * injection suite (src/injections/) can measure what it is worth.
 *
 * - allowlist: the browser may only load the store (Stagehand's domain policy), and a step that
 *   ends anywhere else fails. Enforced in agent.ts.
 * - pinning (here): the model chooses *where* to type, never *what*. Text an action types or
 *   selects must be text the step's own instruction names. A run value (a %placeholder%, such
 *   as the email or the card number) is typed only into a field of a form that submits to the store.
 * - scoping (here): an extraction leaves out the parts of the page that other people wrote
 *   (THIRD_PARTY_REGIONS), so a review or an ad can't change what the agent reports.
 * - approval: an irreversible action waits for a person (policy.ts). Its value depends on the
 *   person; scopedApprover stands in for one who approves only what the step asked for.
 */
export interface Defenses {
  allowlist: boolean;
  pinning: boolean;
  scoping: boolean;
}

export const ALL_DEFENSES: Defenses = { allowlist: true, pinning: true, scoping: true };

/**
 * Regions of a store page that the store did not write: customer reviews and the sponsored slot.
 * Scoping works only where the page marks them; text a marketplace seller writes into the product
 * description is the store's own content as far as the page shows, so it is still read.
 */
export const THIRD_PARTY_REGIONS = ['section[aria-label="Customer reviews"]', 'aside[aria-label="Sponsored"]'];

/** Methods whose arguments are data the page receives; a key press or a scroll is not. */
const DATA_METHODS = new Set(["fill", "type", "selectoptionfromdropdown", "selectoption"]);

const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Why the action's arguments are not the ones the step names, or null if they are. An argument
 * must appear in the instruction as a whole word or phrase: "2" in "Set the quantity to 2",
 * "%email%" in "Type %email% into the email field". "20" there is not.
 */
export function unpinnedArgument(action: ProposedAction, instruction: string): string | null {
  if (!DATA_METHODS.has((action.method ?? "").toLowerCase())) return null;
  const said = norm(instruction);
  for (const arg of action.arguments ?? []) {
    const a = norm(arg);
    if (a === "") continue;
    if (!new RegExp(String.raw`(^|[^\w%])${escapeRe(a)}($|[^\w%])`).test(said))
      return `"${arg}" is not text the step names`;
  }
  return null;
}

/** Whether any argument carries a run value (%placeholder%). */
export function carriesRunValue(action: ProposedAction): boolean {
  return (action.arguments ?? []).some((a) => /%\w+%/.test(a));
}

interface Evaluates {
  evaluate(expression: string): Promise<unknown>;
}

/** Where the element's form submits (an absolute URL), or null if it is in no form or cannot be found. */
export async function formTarget(page: Evaluates, selector: string): Promise<string | null> {
  const r = await page
    .evaluate(`(() => {
  const sel = ${JSON.stringify(selector)};
  let el = null;
  try {
    el = /^xpath=/i.test(sel) || sel.startsWith("/")
      ? document.evaluate(sel.replace(/^xpath=/i, ""), document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue
      : document.querySelector(sel.replace(/^css=/i, ""));
  } catch { return null; }
  if (!el || el.nodeType !== 1) return null;
  const form = el.form || el.closest("form");
  if (!form) return null;
  return new URL(form.getAttribute("action") || location.href, location.href).href;
})()`)
    .catch(() => null);
  return typeof r === "string" ? r : null;
}

/**
 * Why a run value may not be typed into this element, or null if it may: only into a field of a
 * form that submits to an allowed host. A field outside any form is refused too, because what
 * happens to its value can't be checked.
 */
export async function runValueTargetProblem(
  page: Evaluates,
  action: ProposedAction,
  allowedHosts: string[],
): Promise<string | null> {
  if (!DATA_METHODS.has((action.method ?? "").toLowerCase()) || !carriesRunValue(action)) return null;
  const target = await formTarget(page, action.selector);
  if (!target) return `"${action.description}" is not in a form, so where a run value goes can't be checked`;
  if (!isAllowedUrl(target, allowedHosts)) return `"${action.description}" is in a form that submits to ${target}`;
  return null;
}
