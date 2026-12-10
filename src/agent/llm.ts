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
 * - uses structured outputs for every schema-shaped request (or, through a gateway that drops them,
 *   a forced call to a single "respond" tool whose input schema is the requested one),
 * - opts into server-side refusal fallbacks and records which model actually served each call.
 */

type GenerateRequest = Parameters<ClientLLM["generate"]>[0];
type GenerateResult = Awaited<ReturnType<ClientLLM["generate"]>>;
type InMessage = GenerateRequest["messages"][number];
type InBlock = Exclude<InMessage["content"], unknown[]> extends infer B ? B : never;

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

/**
 * How a schema-shaped answer is asked for.
 * - "format": structured outputs (`output_config.format`). Anthropic's API enforces the schema.
 * - "tool": one tool, "respond", whose input schema is the requested one, with tool_choice forcing it.
 *   For a gateway that accepts `output_config.format` but drops it (AiCredits did: the model answered
 *   in prose). The tool's input is the answer.
 */
export type JsonMode = "format" | "tool";
export const JSON_MODES: JsonMode[] = ["format", "tool"];
const RESPOND_TOOL = "respond";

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
  /** At Anthropic list prices (pricing.ts). */
  costUsd: number | null;
  /** What a gateway reported it billed for the call, in rupees (AiCredits puts it in `usage.cost`). */
  billedInr?: number;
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
      /** Null unless every call carries a billed amount; 0 with no calls (a fully cached task costs nothing). */
      billedInr: null as number | null,
    };
    if (this.calls.every((c) => c.billedInr !== undefined)) {
      t.billedInr = this.calls.reduce((sum, c) => sum + (c.billedInr ?? 0), 0);
    }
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
  /** How schema-shaped answers are asked for. Default "format". */
  json?: JsonMode;
  client?: Anthropic;
}

export const FALLBACK_BETA = "server-side-fallback-2026-07-01";

/**
 * The Anthropic client for agent runs. AGENT_BASE_URL and AGENT_AUTH_TOKEN point it at an
 * Anthropic-compatible gateway (such as AiCredits, which takes the key as a Bearer token) without
 * touching ANTHROPIC_* variables: a variable already set in the shell wins over .env, so a
 * gateway configured through ANTHROPIC_BASE_URL in .env could be silently ignored.
 * With neither set, the SDK reads ANTHROPIC_API_KEY (or an `ant auth login` profile) itself.
 */
export function anthropicClient(env: NodeJS.ProcessEnv = process.env): Anthropic {
  const baseURL = env.AGENT_BASE_URL?.trim();
  const authToken = env.AGENT_AUTH_TOKEN?.trim();
  if (!baseURL && !authToken) return new Anthropic();
  return new Anthropic({
    ...(baseURL ? { baseURL } : {}),
    // Bearer only: no x-api-key from the environment goes to the gateway alongside it.
    ...(authToken ? { authToken, apiKey: null } : {}),
  });
}

/** The gateway's host, or null for Anthropic's own API. */
export function gatewayHost(env: NodeJS.ProcessEnv = process.env): string | null {
  const baseURL = env.AGENT_BASE_URL?.trim();
  if (!baseURL) return null;
  try {
    return new URL(baseURL).host;
  } catch {
    return baseURL;
  }
}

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

/**
 * The rupee amount a gateway says it billed, if it says so: AiCredits adds `cost` to `usage`, with
 * `cost_details` in `*_inr` fields. Anything else is not read as a billed amount.
 */
export function billedInr(usage: unknown): number | undefined {
  const u = usage as { cost?: unknown; cost_details?: Record<string, unknown> } | null;
  if (!u || typeof u.cost !== "number" || !Number.isFinite(u.cost)) return undefined;
  const details = Object.keys(u.cost_details ?? {});
  return details.length && details.every((k) => k.endsWith("_inr")) ? u.cost : undefined;
}

export function anthropicClientLLM(opts: AnthropicLlmOptions): ClientLLM {
  const client = opts.client ?? anthropicClient();
  const fallbacks = opts.fallbacks ?? true;
  const jsonMode = opts.json ?? "format";

  return {
    async generate(req: GenerateRequest): Promise<GenerateResult> {
      const wantsJson = req.responseFormat?.type === "json_schema";
      const purpose = req.responseFormat?.type === "json_schema" ? req.responseFormat.name : "text";
      const tools = "tools" in req && req.tools ? req.tools : undefined;
      const schema =
        req.responseFormat?.type === "json_schema"
          ? transformJSONSchema(req.responseFormat.schema as Record<string, unknown>)
          : undefined;
      // Tool mode: the answer is the input of a forced call to one tool. Only when Stagehand sent no tools of its own.
      const viaTool = wantsJson && jsonMode === "tool" && !tools;
      if (viaTool && schema?.type !== "object") {
        throw new LlmOutputError(`${purpose}: tool mode needs an object schema, got ${String(schema?.type)}`);
      }

      const started = Date.now();
      const response = await client.beta.messages.create({
        model: opts.model,
        max_tokens: opts.maxTokens,
        ...(req.systemPrompt ? { system: req.systemPrompt } : {}),
        messages: toAnthropicMessages(req.messages),
        ...(req.stopSequences?.length ? { stop_sequences: req.stopSequences } : {}),
        output_config: {
          effort: opts.effort,
          ...(schema && !viaTool ? { format: { type: "json_schema" as const, schema } } : {}),
        },
        ...(viaTool
          ? {
              tools: [
                {
                  name: RESPOND_TOOL,
                  description: "Give your answer. Its input is the whole answer.",
                  input_schema: schema as Anthropic.Beta.BetaTool.InputSchema,
                },
              ],
              tool_choice: { type: "tool" as const, name: RESPOND_TOOL },
            }
          : {}),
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
      const billed = billedInr(u);
      opts.meter.record({
        purpose,
        model: response.model,
        ...counts,
        thinking: u.output_tokens_details?.thinking_tokens ?? 0,
        ms,
        stopReason: response.stop_reason,
        costUsd: costUsd(response.model, counts),
        ...(billed !== undefined ? { billedInr: billed } : {}),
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
      if (viaTool) {
        const call = response.content.find((b) => b.type === "tool_use" && b.name === RESPOND_TOOL);
        if (call?.type !== "tool_use" || typeof call.input !== "object" || call.input === null) {
          throw new LlmOutputError(`${purpose}: the model did not call the ${RESPOND_TOOL} tool`);
        }
        const structured = call.input as Record<string, unknown>;
        return {
          role: "assistant",
          content: [{ type: "text", text: JSON.stringify(structured) }],
          stopReason: "end_turn",
          usage,
          outputFormat: "json_schema",
          structuredContent: structured,
        } as GenerateResult;
      }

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
