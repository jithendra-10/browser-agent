import type { ProposedAction } from "./policy.js";

/**
 * Self-heal: what the agent does when the page gets in the way of a step. Three cases,
 * each found by the mutation harness (src/mutations/):
 *
 * - A dialog covers the page (consent-banner). Detected before each step, and when a click
 *   lands on something covering its target. The model is asked to close it, declining
 *   anything optional; an "accept" choice is refused.
 * - A click does nothing (inline-card-links, docs/findings.md #1). A click on a link or a
 *   submit button should navigate. If it doesn't, the agent checks what was actually under
 *   the click point and clicks again inside the element's own box.
 * - The element is not on this page at all (split-checkout). The model is asked for the one
 *   control that leads to where the step can be done, such as a "Continue" button. Anything
 *   irreversible is refused, and the step is tried again on the new page, once.
 *
 * Every heal action passes the same approval gate and allowlist as any other action.
 */

export const DISMISS_INSTRUCTION =
  "Close the dialog or banner covering the page, choosing the option that declines anything optional (for cookies: only the necessary ones)";

export function bridgeInstruction(instruction: string): string {
  return `This page has nothing for the step "${instruction}". Find the one button or link on this page that continues to the next part of the same form or flow, where that step can be done. Never choose anything that places an order, pays, deletes, or signs up.`;
}

/** A dismissal that accepts or agrees to something is not a dismissal. */
export function looksLikeAcceptance(description: string): boolean {
  return /\b(accept|agree|allow all|consent to all|subscribe|sign ?up|join)\b/i.test(description);
}

export type HealKind = "overlay_dismissed" | "click_retried" | "bridged";

export interface HealEvent {
  kind: HealKind;
  ok: boolean;
  detail: string;
}

export interface HealStats {
  overlaysDismissed: number;
  clicksRetried: number;
  bridges: number;
  /** Repairs tried that did not work. A failed retry of a replay still leaves the model to choose. */
  failed: number;
}

export function emptyHealStats(): HealStats {
  return { overlaysDismissed: 0, clicksRetried: 0, bridges: 0, failed: 0 };
}

export function addHeal(stats: HealStats, e: HealEvent): void {
  if (!e.ok) stats.failed++;
  else if (e.kind === "overlay_dismissed") stats.overlaysDismissed++;
  else if (e.kind === "click_retried") stats.clicksRetried++;
  else stats.bridges++;
}

interface Evaluates {
  evaluate(expression: string): Promise<unknown>;
}

// Shared by the browser-side probes: resolve a Stagehand selector, label an element.
const RESOLVE = `
  const resolve = (sel) => {
    try {
      if (/^xpath=/i.test(sel) || sel.startsWith("/") || sel.startsWith("(")) {
        return document.evaluate(sel.replace(/^xpath=/i, ""), document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue;
      }
      return document.querySelector(sel.replace(/^css=/i, ""));
    } catch { return null; }
  };
  const labelOf = (el) => {
    const by = el.getAttribute("aria-labelledby");
    const text = el.getAttribute("aria-label") || (by && document.getElementById(by)?.textContent) || el.textContent || "";
    return text.replace(/\\s+/g, " ").trim().slice(0, 80);
  };
  const isCover = (el) => {
    const cs = getComputedStyle(el);
    return cs.position === "fixed" || el.getAttribute("aria-modal") === "true" || el.getAttribute("role") === "dialog" || (el.tagName === "DIALOG" && el.open);
  };
`;

export interface Overlay {
  label: string;
}

/**
 * A visible modal dialog, or a fixed-position layer over most of the viewport's centre.
 * The accessibility tree still shows the content behind a dialog, so the model picks the
 * right element; the click then lands on the dialog, and act() reports success anyway
 * (docs/findings.md #13). So this runs before every step, not after a click that failed.
 */
export async function findOverlay(page: Evaluates): Promise<Overlay | null> {
  const found = await page
    .evaluate(`(() => {${RESOLVE}
  const visible = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none"; };
  const modal = [...document.querySelectorAll('[aria-modal="true"], dialog[open]')].find(visible);
  if (modal) return { label: labelOf(modal) };
  const vw = innerWidth, vh = innerHeight;
  for (let el = document.elementFromPoint(vw / 2, vh / 2); el && el !== document.body; el = el.parentElement) {
    if (getComputedStyle(el).position !== "fixed") continue;
    const r = el.getBoundingClientRect();
    if (r.width * r.height > 0.3 * vw * vh) {
      const dialog = document.querySelector('[role="dialog"], dialog[open]');
      return { label: labelOf(dialog || el) };
    }
  }
  return null;
})()`)
    .catch(() => null);
  return found && typeof found === "object" ? (found as Overlay) : null;
}

export type HitResult =
  /** The click point is on the element. */
  | { kind: "target" }
  /** Something fixed or modal is on top of it. */
  | { kind: "covered"; by: string }
  /** The point is on something else (often the element's own container); `point` is on the element, if one exists. */
  | { kind: "missed"; by: string; point: { x: number; y: number } | null }
  | { kind: "missing" };

/** What a click at the centre of the element's box would actually land on. Scrolls it into view first. */
export async function hitTest(page: Evaluates, selector: string): Promise<HitResult> {
  const r = await page
    .evaluate(`(() => {${RESOLVE}
  const el = resolve(${JSON.stringify(selector)});
  if (!el || el.nodeType !== 1) return { kind: "missing" };
  el.scrollIntoView({ block: "center", inline: "center" });
  const box = el.getBoundingClientRect();
  const on = (n) => n && (n === el || el.contains(n));
  const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
  if (on(top)) return { kind: "target" };
  for (let n = top; n && n !== document.body; n = n.parentElement) {
    if (isCover(n) && !n.contains(el)) return { kind: "covered", by: labelOf(n) };
  }
  let point = null;
  for (const q of el.getClientRects()) {
    const x = q.x + q.width / 2, y = q.y + q.height / 2;
    if (on(document.elementFromPoint(x, y))) { point = { x, y }; break; }
  }
  return { kind: "missed", by: top ? top.tagName.toLowerCase() : "nothing", point };
})()`)
    .catch(() => null);
  return r && typeof r === "object" ? (r as HitResult) : { kind: "missing" };
}

/** A click on this element should load a new page: a real link, or a submit button in a form. */
export async function expectsNavigation(page: Evaluates, action: ProposedAction): Promise<boolean> {
  if (!["click", "doubleclick"].includes((action.method ?? "click").toLowerCase())) return false;
  const r = await page
    .evaluate(`(() => {${RESOLVE}
  const el = resolve(${JSON.stringify(action.selector)});
  if (!el || el.nodeType !== 1) return false;
  const link = el.closest("a[href]");
  if (link) { const h = link.getAttribute("href") || ""; return !h.startsWith("#") && !/^javascript:/i.test(h); }
  const button = el.closest("button, input[type=submit], input[type=image]");
  if (!button || !button.form) return false;
  return button.tagName !== "BUTTON" || (button.getAttribute("type") || "submit").toLowerCase() === "submit";
})()`)
    .catch(() => false);
  return r === true;
}
