/**
 * What a cached element looked like when the model chose it. Before a replay, the element
 * at the cached selector must still look the same; otherwise the cache does not trust it.
 *
 * Deliberately left out: classes, ids and `name` attributes (cosmetic renames should not
 * cost a model call) and digits (prices, cart counts and stock levels change between runs).
 */
export interface Fingerprint {
  tag: string;
  type: string;
  role: string;
  /** Visible text of buttons and links. Empty for form fields. */
  text: string;
  /** Label of a form field: <label>, aria-label or placeholder. */
  label: string;
}

/** Normalized for comparison: whitespace collapsed, lower case, every digit run replaced by "#". */
export function normText(s: string | null | undefined): string {
  return (s ?? "").replace(/\s+/g, " ").trim().toLowerCase().replace(/\d+/g, "#").slice(0, 160);
}

/**
 * Browser-side script that resolves a Stagehand selector ("xpath=/html[1]/...", a bare
 * XPath, or a CSS selector) and returns its fingerprint, or null if nothing is there.
 * A string, not a function, so it runs unchanged through page.evaluate.
 */
export function fingerprintScript(selector: string): string {
  return `(() => {
  const sel = ${JSON.stringify(selector)};
  let el = null;
  try {
    if (/^xpath=/i.test(sel) || sel.startsWith("/") || sel.startsWith("(")) {
      el = document.evaluate(sel.replace(/^xpath=/i, ""), document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue;
    } else {
      el = document.querySelector(sel.replace(/^css=/i, ""));
    }
  } catch { return null; }
  if (!el || el.nodeType !== 1) return null;
  const norm = (s) => (s || "").replace(/\\s+/g, " ").trim().toLowerCase().replace(/\\d+/g, "#").slice(0, 160);
  const tag = el.tagName.toLowerCase();
  const field = tag === "input" || tag === "select" || tag === "textarea";
  let label = el.getAttribute("aria-label") || "";
  if (!label && field && el.labels && el.labels[0]) {
    // A label that wraps its field (radio buttons) also contains the field; take the label's own text.
    const l = el.labels[0].cloneNode(true);
    for (const f of l.querySelectorAll("input,select,textarea")) f.remove();
    label = l.textContent;
  }
  if (!label && field) label = el.getAttribute("placeholder") || "";
  return {
    tag,
    type: (el.getAttribute("type") || "").toLowerCase(),
    role: el.getAttribute("role") || "",
    text: field ? "" : norm(el.textContent),
    label: norm(label),
  };
})()`;
}

interface Evaluates {
  evaluate(expression: string): Promise<unknown>;
}

export async function readFingerprint(page: Evaluates, selector: string): Promise<Fingerprint | null> {
  const fp = await page.evaluate(fingerprintScript(selector)).catch(() => null);
  return fp && typeof fp === "object" ? (fp as Fingerprint) : null;
}

export function sameFingerprint(a: Fingerprint, b: Fingerprint): boolean {
  return a.tag === b.tag && a.type === b.type && a.role === b.role && a.text === b.text && a.label === b.label;
}

/** "/orders/KC-1004?x=1" -> "/orders/kc-#?x=#": where an action led, without run-specific ids. */
export function pathShape(url: string): string {
  try {
    const u = new URL(url);
    return normText(u.pathname + u.search);
  } catch {
    return normText(url);
  }
}
