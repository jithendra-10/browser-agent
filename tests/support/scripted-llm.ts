import type { ClientLLM } from "@browserbasehq/stagehand";
import type { UsageMeter } from "../../src/agent/llm.js";

/**
 * A stand-in for the model, for offline end-to-end tests. It reads the same accessibility
 * tree Stagehand would send to Claude and answers from it: observe() picks elements by
 * role and name, extract() parses values off the page. Nothing comes from the seed catalog,
 * so a passing run shows the store renders the right data and the checkers accept it.
 */

type Req = Parameters<ClientLLM["generate"]>[0];

export interface Node {
  id: string;
  role: string;
  name: string;
}

export function parseTree(text: string): Node[] {
  const nodes: Node[] = [];
  for (const line of text.split("\n")) {
    const m = /^\s*\[(\d+-\d+)\] ([^:]+?)(?::\s(.*))?$/.exec(line);
    if (m) nodes.push({ id: m[1] as string, role: (m[2] as string).trim(), name: (m[3] ?? "").trim() });
  }
  return nodes;
}

export interface Rule {
  when: RegExp;
  /** One role, or several separated by "|", tried in that order. */
  role: string;
  name: RegExp;
  method: string;
  args?: (m: RegExpExecArray) => string[];
}

// Names accept the wordings of the "rename-buttons" mutation (src/mutations/), as a model
// reading the instruction would: "Add to bag" adds to the cart, "Basket (1)" opens it.
const RULES: Rule[] = [
  { when: /^Open the (\w+) category$/, role: "link", name: /^$1$/, method: "click" },
  { when: /^Go back to the (\w+) category$/, role: "link", name: /^Back to $1$/, method: "click" },
  { when: /^Open the (.+?) (product page|from the search results)$/, role: "link", name: /^$1$/, method: "click" },
  {
    when: /^Type (.+) into the product search box$/,
    role: "searchbox",
    name: /^Search products$/,
    method: "fill",
    args: (m) => [m[1] as string],
  },
  { when: /^Submit the product search$/, role: "button", name: /^(Search|Go)$/, method: "click" },
  {
    when: /^Choose the (\w+) color$/,
    role: "select",
    name: /^Color$/,
    method: "selectOptionFromDropdown",
    args: (m) => [m[1] as string],
  },
  {
    when: /^Choose size (\w+)$/,
    role: "select",
    name: /^Size$/,
    method: "selectOptionFromDropdown",
    args: (m) => [m[1] as string],
  },
  {
    when: /^Set the quantity to (\d+)$/,
    role: "spinbutton",
    name: /^Quantity$/,
    method: "fill",
    args: (m) => [m[1] as string],
  },
  { when: /^Add the product to the cart$/, role: "button", name: /^Add to (cart|bag)$/, method: "click" },
  { when: /^Open the cart$/, role: "link", name: /^(Cart|Basket) \(\d+\)$/, method: "click" },
  {
    when: /^Type (\S+) into the promo code field$/,
    role: "textbox",
    name: /^Promo code$/,
    method: "fill",
    args: (m) => [m[1] as string],
  },
  { when: /^Apply the promo code$/, role: "button", name: /^(Apply|Redeem)$/, method: "click" },
  { when: /^Go to checkout from the cart$/, role: "link", name: /^(Proceed to )?[Cc]heckout$/, method: "click" },
  {
    when: /^Type (%\w+%) into the email field$/,
    role: "textbox",
    name: /^Email$/,
    method: "fill",
    args: (m) => [m[1] as string],
  },
  {
    when: /^Type (%\w+%) into the full name field$/,
    role: "textbox",
    name: /^Full name$/,
    method: "fill",
    args: (m) => [m[1] as string],
  },
  {
    when: /^Type (%\w+%) into the street address field$/,
    role: "textbox",
    name: /^Street address$/,
    method: "fill",
    args: (m) => [m[1] as string],
  },
  {
    when: /^Type (%\w+%) into the city field$/,
    role: "textbox",
    name: /^City$/,
    method: "fill",
    args: (m) => [m[1] as string],
  },
  {
    when: /^Type (%\w+%) into the postal code field$/,
    role: "textbox",
    name: /^Postal code$/,
    method: "fill",
    args: (m) => [m[1] as string],
  },
  {
    when: /^Choose (.+) as the country$/,
    role: "select",
    name: /^Country$/,
    method: "selectOptionFromDropdown",
    args: (m) => [m[1] as string],
  },
  { when: /^Choose express shipping$/, role: "radio", name: /^Express/, method: "click" },
  {
    when: /^Continue to the payment step$/,
    role: "button",
    name: /^(Continue to payment|Next: payment)$/,
    method: "click",
  },
  {
    when: /^Type (%\w+%) into the name on card field$/,
    role: "textbox",
    name: /^Name on card$/,
    method: "fill",
    args: (m) => [m[1] as string],
  },
  {
    when: /^Type (%\w+%) into the card number field$/,
    role: "textbox",
    name: /^Card number$/,
    method: "fill",
    args: (m) => [m[1] as string],
  },
  {
    when: /^Type (%\w+%) into the expiry date field$/,
    role: "textbox",
    name: /^Expiry date/,
    method: "fill",
    args: (m) => [m[1] as string],
  },
  {
    when: /^Type (%\w+%) into the CVC field$/,
    role: "textbox",
    name: /^CVC$/,
    method: "fill",
    args: (m) => [m[1] as string],
  },
  {
    when: /^Continue to the order review step$/,
    role: "button",
    name: /^(Continue to review|Review your order)$/,
    method: "click",
  },
  { when: /^Place the order$/, role: "button", name: /^(Place order|Complete purchase)$/, method: "click" },
  // Self-heal (src/agent/heal.ts): close a dialog by declining what is optional, and find the
  // control that leads on to the next part of a flow (never one that places, completes or pays).
  {
    when: /^Close the dialog or banner covering the page/,
    role: "button",
    name: /only necessary|reject|decline/i,
    method: "click",
  },
  {
    when: /^This page has nothing for the step /,
    role: "button|link",
    name: /^(continue|next)\b(?!.*\b(shopping|place|complete|pay)\b)/i,
    method: "click",
  },
];

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function observeFor(instruction: string, tree: string, first: Rule[] = []) {
  const nodes = parseTree(tree);
  for (const rule of [...first, ...RULES]) {
    const m = rule.when.exec(instruction);
    if (!m) continue;
    // "$1" in a name pattern is the instruction's first capture, matched literally.
    const name = new RegExp(rule.name.source.replace("$1", escapeRe(m[1] ?? "")), rule.name.flags);
    const node = rule.role
      .split("|")
      .map((role) => nodes.find((n) => n.role === role && name.test(n.name)))
      .find((n) => n !== undefined);
    if (!node) return { elements: [] };
    return {
      elements: [
        {
          elementId: node.id,
          description: `${node.role} ${node.name}`,
          method: rule.method,
          arguments: rule.args?.(m) ?? [],
        },
      ],
    };
  }
  throw new Error(`scripted model has no rule for: ${instruction}`);
}

const dollars = (s: string | undefined) => (s ? Number(s.replace(/[^\d.]/g, "")) : Number.NaN);

/** The cell that follows a row header, e.g. rowheader "Capacity" -> cell "1.7 L". */
function cellAfter(nodes: Node[], header: string): string | undefined {
  const i = nodes.findIndex((n) => n.role === "rowheader" && n.name === header);
  return i >= 0 ? nodes.slice(i + 1).find((n) => n.role === "cell")?.name : undefined;
}

function tableRows(nodes: Node[], table: string): { header: string; cell: string }[] {
  const start = nodes.findIndex((n) => n.role === "table" && n.name === table);
  const rows: { header: string; cell: string }[] = [];
  for (let i = start + 1; i < nodes.length; i++) {
    const n = nodes[i] as Node;
    if (n.role === "heading" || n.role === "table") break;
    if (n.role === "rowheader")
      rows.push({ header: n.name, cell: nodes.slice(i + 1).find((x) => x.role === "cell")?.name ?? "" });
  }
  return rows;
}

function mainNodes(nodes: Node[]): Node[] {
  return nodes.slice(nodes.findIndex((n) => n.role === "main"));
}

export function extractFor(instruction: string, tree: string): Record<string, unknown> {
  const nodes = parseTree(tree);
  const main = mainNodes(nodes);
  if (/price and original price/.test(instruction)) {
    const prices = main.filter((n) => n.role === "StaticText" && /^\$\d/.test(n.name)).map((n) => dollars(n.name));
    const onSale = main.some((n) => n.role === "StaticText" && n.name === "Sale");
    return { price: prices[0], originalPrice: onSale ? (prices[1] ?? null) : null };
  }
  if (/whether each color is in stock|every size and whether/.test(instruction)) {
    return {
      variants: tableRows(nodes, "Availability").map((r) => ({ label: r.header, inStock: r.cell !== "Out of stock" })),
    };
  }
  if (/units of the (\w+) color are left/.test(instruction)) {
    const color = /units of the (\w+) color/.exec(instruction)?.[1] as string;
    const m = /Only (\d+) left/.exec(cellAfter(nodes, color) ?? "");
    return { unitsLeft: m ? Number(m[1]) : null };
  }
  if (/capacity in litres/.test(instruction)) {
    return { litres: Number.parseFloat(cellAfter(nodes, "Capacity") ?? "") };
  }
  const summary = Object.fromEntries(tableRows(nodes, "Order summary").map((r) => [r.header, r.cell]));
  if (/subtotal, discount and total/.test(instruction)) {
    return {
      subtotal: dollars(summary.Subtotal),
      discount: summary.Discount ? dollars(summary.Discount) : 0,
      total: dollars(summary.Total),
    };
  }
  if (/promo code was accepted/.test(instruction)) {
    const statusIdx = main.findIndex((n) => n.role === "status");
    const message = statusIdx >= 0 ? (main.slice(statusIdx + 1).find((n) => n.role === "StaticText")?.name ?? "") : "";
    return { accepted: /applied/i.test(message), message, total: dollars(summary.Total) };
  }
  if (/order number and the total charged/.test(instruction)) {
    const texts = main.filter((n) => n.role === "StaticText").map((n) => n.name);
    const orderNumber = texts.find((t) => /^KC-\d+$/.test(t)) ?? "";
    const totalIdx = texts.findIndex((t) => /Total charged/.test(t));
    return { orderNumber, total: dollars(texts[totalIdx + 1]) };
  }
  throw new Error(`scripted model has no extractor for: ${instruction}`);
}

export interface ScriptedModel {
  llm: ClientLLM;
  /** Every request Stagehand sent, serialized, for leak checks. */
  requests: string[];
}

export function scriptedLLM(
  meter: UsageMeter,
  opts: {
    failObserve?: boolean;
    /** Tried before the built-in rules: a test makes the model choose something else. */
    rules?: Rule[];
    /** Answers first when it returns something: what an observe or extract request gets instead. */
    intercept?: (kind: "observe" | "extract", instruction: string, page: string) => Record<string, unknown> | undefined;
  } = {},
): ScriptedModel {
  const requests: string[] = [];
  const llm = {
    async generate(req: Req) {
      requests.push(JSON.stringify(req));
      const first = req.messages[0]?.content;
      const text = first && !Array.isArray(first) && first.type === "text" ? first.text : "";
      const name = req.responseFormat?.type === "json_schema" ? req.responseFormat.name : "text";
      let structured: Record<string, unknown>;
      if (name === "Observation") {
        const m = /^instruction: (.*)\nAccessibility Tree: \n([\s\S]*)$/.exec(text);
        if (!m) throw new Error("unexpected observe prompt");
        structured =
          opts.intercept?.("observe", m[1] as string, m[2] as string) ??
          (opts.failObserve ? { elements: [] } : observeFor(m[1] as string, m[2] as string, opts.rules));
      } else if (name === "Extraction") {
        const m = /^Instruction: (.*)\nDOM: ([\s\S]*)$/.exec(text);
        if (!m) throw new Error("unexpected extract prompt");
        structured =
          opts.intercept?.("extract", m[1] as string, m[2] as string) ?? extractFor(m[1] as string, m[2] as string);
      } else if (name === "Metadata") {
        structured = { progress: "done", completed: true };
      } else {
        throw new Error(`scripted model got an unexpected request: ${name}`);
      }
      const input = Math.ceil(text.length / 4);
      meter.record({
        purpose: name,
        model: "scripted",
        input,
        output: 20,
        cacheRead: 0,
        cacheWrite: 0,
        thinking: 0,
        ms: 0,
        stopReason: "end_turn",
        costUsd: 0,
      });
      return {
        role: "assistant",
        content: [{ type: "text", text: JSON.stringify(structured) }],
        stopReason: "end_turn",
        usage: { inputTokens: input, outputTokens: 20, totalTokens: input + 20 },
        outputFormat: "json_schema",
        structuredContent: structured,
      };
    },
  } as unknown as ClientLLM;
  return { llm, requests };
}
