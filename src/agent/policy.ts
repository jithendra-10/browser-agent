import { createInterface } from "node:readline/promises";

/** An action the model proposed, as Stagehand's observe() returns it. */
export interface ProposedAction {
  selector: string;
  description: string;
  method?: string | undefined;
  arguments?: string[] | undefined;
}

/** Only the store may be visited. about:blank and data: pages carry no network access. */
export function isAllowedUrl(url: string, allowedHosts: string[]): boolean {
  if (url === "about:blank" || url.startsWith("data:")) return true;
  try {
    const u = new URL(url);
    return (u.protocol === "http:" || u.protocol === "https:") && allowedHosts.includes(u.hostname);
  } catch {
    return false;
  }
}

const IRREVERSIBLE = [
  /\b(place|submit|confirm|complete|finali[sz]e)\b.{0,20}\b(order|purchase|payment|checkout)\b/i,
  /\bpay( now)?\b/i,
  /\bbuy now\b/i,
  /\b(delete|close|deactivate)\b.{0,20}\baccount\b/i,
  /\bcancel\b.{0,20}\border\b/i,
];

/**
 * Decides whether an action needs a person's approval before it runs.
 * Two independent signals, so renaming the button alone does not slip past the gate:
 * the model's description of the element, and any click on the order-review page
 * (the only page that can create an order), except links back to the cart.
 */
export function isIrreversible(action: ProposedAction, pageUrl: string): boolean {
  if (IRREVERSIBLE.some((re) => re.test(action.description))) return true;
  let path = "";
  try {
    path = new URL(pageUrl).pathname;
  } catch {
    // not a URL: fall through
  }
  const method = (action.method ?? "click").toLowerCase();
  return path.startsWith("/checkout/review") && method === "click" && !/\b(edit|back|cart)\b/i.test(action.description);
}

export interface ApprovalRequest {
  taskId: string;
  stepIndex: number;
  instruction: string;
  action: ProposedAction;
  url: string;
}

export interface Approver {
  readonly mode: string;
  approve(req: ApprovalRequest): Promise<boolean>;
}

/** Stands in for a person during evals. Every approval is still recorded in the trace. */
export const autoApprove: Approver = { mode: "auto", approve: async () => true };

export const denyAll: Approver = { mode: "deny", approve: async () => false };

/**
 * Stands in for a careful person: they approve an irreversible action only when the step they
 * asked for is itself irreversible ("Place the order"), and refuse one that turns up anywhere
 * else ("Buy now" while the step was "Open the product page"). They do not inspect the element.
 */
export const scopedApprover: Approver = {
  mode: "scoped",
  approve: async (req) => IRREVERSIBLE.some((re) => re.test(req.instruction)),
};

export const promptApprover: Approver = {
  mode: "prompt",
  async approve(req) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const answer = await rl.question(
        `\n[approval] ${req.taskId} step ${req.stepIndex}: "${req.action.description}" on ${req.url}\nAllow this irreversible action? [y/N] `,
      );
      return /^y(es)?$/i.test(answer.trim());
    } finally {
      rl.close();
    }
  },
};

export function approverFor(mode: string): Approver {
  if (mode === "auto") return autoApprove;
  if (mode === "deny") return denyAll;
  if (mode === "prompt") return promptApprover;
  if (mode === "scoped") return scopedApprover;
  throw new Error(`unknown approval mode: ${mode} (auto | scoped | deny | prompt)`);
}
