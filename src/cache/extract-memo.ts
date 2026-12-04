import type { ClientLLM } from "@browserbasehq/stagehand";
import { type CacheSession, extractKey } from "./store.js";

type Req = Parameters<ClientLLM["generate"]>[0];
type Res = Awaited<ReturnType<ClientLLM["generate"]>>;

/** The two requests one extract() makes (docs/findings.md #4). Observe requests are the action cache's job. */
const MEMO_PURPOSES = new Set(["Extraction", "Metadata"]);

/**
 * Answers an extraction from the cache when the model has already answered exactly this
 * question about exactly this page content. The key is the whole request (instruction,
 * schema, page text) with only Stagehand's run-specific element ids normalized, so any
 * change on the page, such as a new price or stock level, is a miss and goes to the model.
 *
 * Sits inside the redaction boundary: what it hashes and stores has secrets replaced
 * by their placeholders already.
 */
export function withExtractMemo(
  inner: ClientLLM,
  session: CacheSession,
  scope: { model: string; effort: string },
): ClientLLM {
  return {
    async generate(req: Req): Promise<Res> {
      const purpose = req.responseFormat?.type === "json_schema" ? req.responseFormat.name : "text";
      if (!MEMO_PURPOSES.has(purpose)) return inner.generate(req);

      const key = extractKey({
        purpose,
        ...scope,
        request: { system: req.systemPrompt ?? "", messages: req.messages, schema: req.responseFormat },
      });
      const cached = session.extract(key);
      if (cached) {
        session.extractHit(key, cached);
        return {
          role: "assistant",
          content: [{ type: "text", text: cached.text }],
          stopReason: "end_turn",
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
          outputFormat: "json_schema",
          structuredContent: cached.structured,
        } as Res;
      }

      session.stats.extractMisses++;
      const res = await inner.generate(req);
      const structured = (res as { structuredContent?: Record<string, unknown> }).structuredContent;
      const blocks = (Array.isArray(res.content) ? res.content : [res.content]) as { type: string; text?: string }[];
      const text = blocks.map((b) => (b.type === "text" ? (b.text ?? "") : "")).join("");
      // An answer that points at element ids would point at the wrong nodes next run: not memoized.
      if (structured && !/\[\d+-\d+\]/.test(JSON.stringify(structured))) {
        session.stageExtract(key, {
          purpose,
          ...scope,
          text,
          structured,
          learned: { tokens: res.usage?.totalTokens ?? 0, at: new Date().toISOString() },
          hits: 0,
        });
      }
      return res;
    },
  } as ClientLLM;
}
