import Anthropic from "@anthropic-ai/sdk";
import { transformJSONSchema } from "@anthropic-ai/sdk/lib/transform-json-schema";
import type { ClientLLM } from "@browserbasehq/stagehand";
import { costUsd } from "./pricing.js";

/**
 * Stagehand's model hook, backed by the official Anthropic SDK.
 *
 * Why not Stagehand's built-in "anthropic/..." provider: this adapter
 * - records exact token counts (including cache reads/writes and thinking) per call,
 * - sends only parameters current models accept (no sampling parameters, no forced tool choice),
 * - uses structured outputs for every schema-shaped request,
 * - opts into server-side refusal fallbacks and records which model actually served each call.
 */

type GenerateRequest = Parameters<ClientLLM["generate"]>[0];
type GenerateResult = Awaited<ReturnType<ClientLLM["generate"]>>;
type InMessage = GenerateRequest["messages"][number];
type InBlock = Exclude<InMessage["content"], unknown[]> extends infer B ? B : never;

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface LlmCall {
  /** Stagehand's schema name ("Observation", "Extraction", ...) or "text". */
  purpose: string;
  /** Model that served the call; differs from the requested one after a fallback. */
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  thinking: number;
  ms: number;
  stopReason: string | null;
  costUsd: number | null;
}

export class UsageMeter {
  calls: LlmCall[] = [];
  record(call: LlmCall): void {
    this.calls.push(call);
  }
  totals() {
    const t = {
      calls: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      thinking: 0,
      ms: 0,
      costUsd: 0 as number | null,
    };
    for (const c of this.calls) {
      t.calls++;
      t.input += c.input;
      t.output += c.output;
      t.cacheRead += c.cacheRead;
      t.cacheWrite += c.cacheWrite;
      t.thinking += c.thinking;
      t.ms += c.ms;
      t.costUsd = t.costUsd === null || c.costUsd === null ? null : t.costUsd + c.costUsd;
    }
    return t;
  }
}

export class LlmRefusalError extends Error {
  constructor(readonly category: string | null) {
    super(`model declined the request${category ? ` (${category})` : ""}`);
    this.name = "LlmRefusalError";
  }
}

export class LlmOutputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LlmOutputError";
  }
}

export interface AnthropicLlmOptions {
  model: string;
  effort: Effort;
  maxTokens: number;
  meter: UsageMeter;
  /** Server-side refusal fallback ("default" routing). On by default. */
  fallbacks?: boolean;
  client?: Anthropic;
}

const FALLBACK_BETA = "server-side-fallback-2026-07-01";

function toBlock(b: InBlock): Anthropic.Beta.BetaContentBlockParam {
  switch (b.type) {
    case "text":
      return { type: "text", text: b.text };
    case "image":
      return {
        type: "image",
        source: { type: "base64", media_type: b.mimeType as "image/png", data: b.data },
      };
    case "tool_use":
      return { type: "tool_use", id: b.id, name: b.name, input: b.input };
    case "tool_result":
      return {
        type: "tool_result",
        tool_use_id: b.toolUseId,
        content: b.content.map((c) =>
          c.type === "text"
            ? { type: "text" as const, text: c.text }
            : {
                type: "image" as const,
                source: { type: "base64" as const, media_type: c.mimeType as "image/png", data: c.data },
              },
        ),
        ...(b.isError ? { is_error: true } : {}),
      };
  }
}

export function toAnthropicMessages(messages: InMessage[]): Anthropic.Beta.BetaMessageParam[] {
  return messages.map((m) => ({
    role: m.role,
    content: (Array.isArray(m.content) ? m.content : [m.content]).map((b) => toBlock(b as InBlock)),
  }));
}

export function anthropicClientLLM(opts: AnthropicLlmOptions): ClientLLM {
  const client = opts.client ?? new Anthropic();
  const fallbacks = opts.fallbacks ?? true;

  return {
    async generate(req: GenerateRequest): Promise<GenerateResult> {
      const wantsJson = req.responseFormat?.type === "json_schema";
      const purpose = req.responseFormat?.type === "json_schema" ? req.responseFormat.name : "text";
      const tools = "tools" in req && req.tools ? req.tools : undefined;

      const started = Date.now();
      const response = await client.beta.messages.create({
        model: opts.model,
        max_tokens: opts.maxTokens,
        ...(req.systemPrompt ? { system: req.systemPrompt } : {}),
        messages: toAnthropicMessages(req.messages),
        ...(req.stopSequences?.length ? { stop_sequences: req.stopSequences } : {}),
        output_config: {
          effort: opts.effort,
          ...(req.responseFormat?.type === "json_schema"
            ? {
                format: {
                  type: "json_schema" as const,
                  schema: transformJSONSchema(req.responseFormat.schema as Record<string, unknown>),
                },
              }
            : {}),
        },
        ...(tools
          ? {
              tools: tools.map((t) => ({
                name: t.name,
                ...(t.description ? { description: t.description } : {}),
                input_schema: t.inputSchema as Anthropic.Beta.BetaTool.InputSchema,
              })),
              // Forced tool choice is rejected by current models; "required" becomes auto and the prompt steers.
              tool_choice: { type: "toolChoice" in req && req.toolChoice?.mode === "none" ? "none" : "auto" },
            }
          : {}),
        ...(fallbacks ? { betas: [FALLBACK_BETA], fallbacks: "default" as const } : {}),
      });
      const ms = Date.now() - started;

      const u = response.usage;
      const counts = {
        input: u.input_tokens,
        output: u.output_tokens,
        cacheRead: u.cache_read_input_tokens ?? 0,
        cacheWrite: u.cache_creation_input_tokens ?? 0,
      };
      opts.meter.record({
        purpose,
        model: response.model,
        ...counts,
        thinking: u.output_tokens_details?.thinking_tokens ?? 0,
        ms,
        stopReason: response.stop_reason,
        costUsd: costUsd(response.model, counts),
      });

      if (response.stop_reason === "refusal") {
        throw new LlmRefusalError(response.stop_details?.category ?? null);
      }
      if (response.stop_reason === "max_tokens") {
        throw new LlmOutputError(`hit max_tokens (${opts.maxTokens}) on a ${purpose} request`);
      }

      const usage = {
        inputTokens: counts.input + counts.cacheRead + counts.cacheWrite,
        outputTokens: counts.output,
        totalTokens: counts.input + counts.cacheRead + counts.cacheWrite + counts.output,
        reasoningTokens: u.output_tokens_details?.thinking_tokens ?? 0,
        cachedInputTokens: counts.cacheRead,
      };
      const text = response.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");

      if (wantsJson) {
        let structured: Record<string, unknown>;
        try {
          structured = JSON.parse(text) as Record<string, unknown>;
        } catch {
          throw new LlmOutputError(`${purpose}: response was not valid JSON`);
        }
        return {
          role: "assistant",
          content: [{ type: "text", text }],
          stopReason: response.stop_reason ?? "end_turn",
          usage,
          outputFormat: "json_schema",
          structuredContent: structured,
        } as GenerateResult;
      }

      type OutBlock =
        | { type: "text"; text: string }
        | { type: "tool_use"; id: string; name: string; input: Record<string, never> };
      const content = response.content.flatMap((b): OutBlock[] => {
        if (b.type === "text") return [{ type: "text", text: b.text }];
        if (b.type === "tool_use")
          return [{ type: "tool_use", id: b.id, name: b.name, input: b.input as Record<string, never> }];
        return [];
      });
      return {
        role: "assistant",
        content,
        stopReason: response.stop_reason ?? "end_turn",
        usage,
      } as GenerateResult;
    },
  } as ClientLLM;
}
