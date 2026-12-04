import type { ClientLLM } from "@browserbasehq/stagehand";
import type { Variables } from "../tasks/types.js";
import { redact } from "./variables.js";

type Req = Parameters<ClientLLM["generate"]>[0];

/**
 * Scrubs secret values out of every request before it reaches the model.
 *
 * Stagehand's variables keep a card number out of the instruction, but once the field is
 * filled, the accessibility tree sent on the next step shows its value. This wrapper is the
 * model boundary: whatever the page shows, the model receives `%cardNumber%` instead.
 * Images are not scrubbed, so the agent never sends screenshots (see docs/findings.md).
 */
export function withRedaction(inner: ClientLLM, vars: Variables): ClientLLM {
  const scrub = (text: string) => redact(text, vars);
  const scrubBlock = <B extends { type: string }>(b: B): B => {
    if (b.type === "text") return { ...b, text: scrub((b as unknown as { text: string }).text) };
    if (b.type === "tool_result") {
      const tr = b as unknown as { content: { type: string }[] };
      return { ...b, content: tr.content.map(scrubBlock) };
    }
    return b;
  };
  return {
    generate(req: Req) {
      const clean = {
        ...req,
        ...(req.systemPrompt ? { systemPrompt: scrub(req.systemPrompt) } : {}),
        messages: req.messages.map((m) => ({
          ...m,
          content: Array.isArray(m.content) ? m.content.map(scrubBlock) : scrubBlock(m.content),
        })),
      } as Req;
      return inner.generate(clean);
    },
  } as ClientLLM;
}
