import type Anthropic from "@anthropic-ai/sdk";
import type { ClientLLM } from "@browserbasehq/stagehand";
import { describe, expect, it } from "vitest";
import { anthropicClientLLM, LlmOutputError, LlmRefusalError, UsageMeter } from "../src/agent/llm.js";
import { costUsd } from "../src/agent/pricing.js";

type Req = Parameters<ClientLLM["generate"]>[0];

function fakeClient(response: Record<string, unknown>) {
  const sent: Record<string, unknown>[] = [];
  const client = {
    beta: {
      messages: {
        create: async (params: Record<string, unknown>) => {
          sent.push(params);
          return {
            model: "claude-opus-5-5",
            stop_reason: "end_turn",
            stop_details: null,
            content: [{ type: "text", text: '{"elements":[]}' }],
            usage: {
              input_tokens: 1000,
              output_tokens: 50,
              cache_read_input_tokens: 200,
              cache_creation_input_tokens: 0,
              output_tokens_details: { thinking_tokens: 30 },
            },
            ...response,
          };
        },
      },
    },
  } as unknown as Anthropic;
  return { client, sent };
}

const observeReq = {
  systemPrompt: "find elements",
  temperature: 0.1,
  messages: [{ role: "user", content: { type: "text", text: "instruction: click it" } }],
  responseFormat: {
    type: "json_schema",
    name: "Observation",
    schema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: { elements: { type: "array", items: { type: "string", pattern: "^\\d+-\\d+$" }, minItems: 2 } },
      required: ["elements"],
    },
  },
} as unknown as Req;

describe("anthropicClientLLM", () => {
  it("sends structured output, effort and fallbacks, and never sampling parameters", async () => {
    const { client, sent } = fakeClient({});
    const meter = new UsageMeter();
    const llm = anthropicClientLLM({ model: "claude-opus-5-5", effort: "medium", maxTokens: 16000, meter, client });
    const res = (await llm.generate(observeReq)) as unknown as {
      structuredContent: unknown;
      usage: Record<string, number>;
    };

    const p = sent[0] as Record<string, unknown>;
    expect(p.model).toBe("claude-opus-5-5");
    expect(p).not.toHaveProperty("temperature");
    expect(p).not.toHaveProperty("thinking");
    expect(p.system).toBe("find elements");
    expect(p.betas).toEqual(["server-side-fallback-2026-07-01"]);
    expect(p.fallbacks).toBe("default");
    const config = p.output_config as { effort: string; format: { type: string; schema: Record<string, unknown> } };
    expect(config.effort).toBe("medium");
    expect(config.format.type).toBe("json_schema");
    // Transformed for structured outputs: closed objects, no $schema, unsupported keywords moved to descriptions.
    expect(config.format.schema).not.toHaveProperty("$schema");
    expect(config.format.schema.additionalProperties).toBe(false);
    expect(JSON.stringify(config.format.schema)).not.toContain('"minItems":2');

    expect(res.structuredContent).toEqual({ elements: [] });
    expect(res.usage).toMatchObject({
      inputTokens: 1200,
      outputTokens: 50,
      cachedInputTokens: 200,
      reasoningTokens: 30,
    });
    expect(meter.calls).toHaveLength(1);
    expect(meter.calls[0]).toMatchObject({ purpose: "Observation", input: 1000, cacheRead: 200, thinking: 30 });
    expect(meter.calls[0]?.costUsd).toBeCloseTo(
      costUsd("claude-opus-5-5", { input: 1000, output: 50, cacheRead: 200, cacheWrite: 0 }) ?? -1,
    );
  });

  it("can turn fallbacks off", async () => {
    const { client, sent } = fakeClient({});
    await anthropicClientLLM({
      model: "claude-opus-5-5",
      effort: "low",
      maxTokens: 100,
      meter: new UsageMeter(),
      client,
      fallbacks: false,
    }).generate(observeReq);
    expect(sent[0]).not.toHaveProperty("fallbacks");
    expect(sent[0]).not.toHaveProperty("betas");
  });

  it("raises typed errors for refusals, truncation and bad JSON, after recording usage", async () => {
    const meter = new UsageMeter();
    const make = (r: Record<string, unknown>) =>
      anthropicClientLLM({
        model: "claude-opus-5-5",
        effort: "low",
        maxTokens: 100,
        meter,
        client: fakeClient(r).client,
      });
    await expect(
      make({ stop_reason: "refusal", stop_details: { category: "cyber" } }).generate(observeReq),
    ).rejects.toBeInstanceOf(LlmRefusalError);
    await expect(make({ stop_reason: "max_tokens" }).generate(observeReq)).rejects.toBeInstanceOf(LlmOutputError);
    await expect(make({ content: [{ type: "text", text: "not json" }] }).generate(observeReq)).rejects.toBeInstanceOf(
      LlmOutputError,
    );
    expect(meter.calls).toHaveLength(3);
  });

  it("prices the model that actually served the call", async () => {
    const meter = new UsageMeter();
    const { client } = fakeClient({ model: "claude-opus-4-8" });
    await anthropicClientLLM({ model: "claude-opus-5-5", effort: "low", maxTokens: 100, meter, client }).generate(
      observeReq,
    );
    expect(meter.calls[0]?.model).toBe("claude-opus-4-8");
    expect(meter.calls[0]?.costUsd).toBeCloseTo((1000 * 5 + 200 * 0.5 + 50 * 25) / 1e6);
  });
});

describe("pricing", () => {
  it("prices Opus 5.5 and refuses to guess unknown models", () => {
    expect(costUsd("claude-opus-5-5", { input: 1_000_000, output: 1_000_000, cacheRead: 0, cacheWrite: 0 })).toBe(24);
    expect(costUsd("claude-opus-5-5", { input: 0, output: 0, cacheRead: 0, cacheWrite: 1_000_000 })).toBe(5);
    expect(costUsd("mystery-model", { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 })).toBeNull();
  });
});

describe("gateway configuration", () => {
  it("talks to Anthropic directly unless the project's own variables name a gateway", async () => {
    const { anthropicClient, gatewayHost } = await import("../src/agent/llm.js");
    const direct = anthropicClient({ ANTHROPIC_API_KEY: "sk-ant-test" });
    expect(direct.baseURL).toBe("https://api.anthropic.com");
    expect(gatewayHost({})).toBeNull();

    // ANTHROPIC_* from the shell would win over .env, so the gateway has variables of its own.
    const env = {
      ANTHROPIC_BASE_URL: "https://api.anthropic.com",
      ANTHROPIC_API_KEY: "sk-ant-should-not-be-sent",
      AGENT_BASE_URL: "https://api.aicredits.in",
      AGENT_AUTH_TOKEN: " sk-gateway-test ",
    };
    const gw = anthropicClient(env);
    expect(gw.baseURL).toBe("https://api.aicredits.in");
    expect(gw.authToken).toBe("sk-gateway-test");
    expect(gw.apiKey).toBeNull();
    expect(gatewayHost(env)).toBe("api.aicredits.in");
  });

  it("prices a model id as a gateway reports it", () => {
    const counts = { input: 1_000_000, output: 1_000_000, cacheRead: 0, cacheWrite: 0 };
    const listed = costUsd("claude-haiku-5-5", counts);
    expect(listed).not.toBeNull();
    expect(costUsd("claude-haiku-5.5", counts)).toBe(listed);
    expect(costUsd("anthropic/claude-haiku-5.5", counts)).toBe(listed);
    expect(costUsd("anthropic/some-unpriced-model", counts)).toBeNull();
  });
});

describe("tool mode, for a gateway that drops the JSON schema", () => {
  const toolAnswer = {
    stop_reason: "tool_use",
    content: [{ type: "tool_use", id: "toolu_1", name: "respond", input: { elements: ["1-2", "1-3"] } }],
  };

  it("asks for the answer as a forced call to one tool whose input schema is the requested one", async () => {
    const { client, sent } = fakeClient(toolAnswer);
    const meter = new UsageMeter();
    const llm = anthropicClientLLM({ model: "m", effort: "low", maxTokens: 1000, meter, client, json: "tool" });
    const res = (await llm.generate(observeReq)) as unknown as {
      structuredContent: unknown;
      content: { text: string }[];
      stopReason: string;
    };

    const p = sent[0] as {
      output_config: Record<string, unknown>;
      tools: { name: string; input_schema: Record<string, unknown> }[];
      tool_choice: unknown;
    };
    expect(p.output_config).toEqual({ effort: "low" });
    expect(p.tools.map((t) => t.name)).toEqual(["respond"]);
    expect(p.tools[0]?.input_schema.additionalProperties).toBe(false);
    expect(p.tools[0]?.input_schema).not.toHaveProperty("$schema");
    expect(p.tool_choice).toEqual({ type: "tool", name: "respond" });

    expect(res.structuredContent).toEqual({ elements: ["1-2", "1-3"] });
    expect(JSON.parse(res.content[0]?.text ?? "")).toEqual({ elements: ["1-2", "1-3"] });
    expect(res.stopReason).toBe("end_turn");
  });

  it("fails the call when the model answers without the tool", async () => {
    const { client } = fakeClient({ content: [{ type: "text", text: "Two elements." }] });
    const llm = anthropicClientLLM({
      model: "m",
      effort: "low",
      maxTokens: 1000,
      meter: new UsageMeter(),
      client,
      json: "tool",
    });
    await expect(llm.generate(observeReq)).rejects.toThrow(LlmOutputError);
  });

  it("records what the gateway billed in rupees, and only that", async () => {
    const { billedInr } = await import("../src/agent/llm.js");
    const gateway = {
      input_tokens: 18,
      output_tokens: 36,
      cost: 0.0021,
      cost_details: { prompt_cost_inr: 0.0002, completion_cost_inr: 0.0019 },
    };
    expect(billedInr(gateway)).toBe(0.0021);
    expect(billedInr({ input_tokens: 18, output_tokens: 36 })).toBeUndefined();
    expect(billedInr({ cost: 0.0021, cost_details: { prompt_cost_usd: 0.0002 } })).toBeUndefined();
    expect(billedInr({ cost: 0.0021 })).toBeUndefined();

    const { client } = fakeClient({
      ...toolAnswer,
      usage: { ...gateway, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    });
    const meter = new UsageMeter();
    const llm = anthropicClientLLM({ model: "m", effort: "low", maxTokens: 1000, meter, client, json: "tool" });
    await llm.generate(observeReq);
    await llm.generate(observeReq);
    expect(meter.calls[0]?.billedInr).toBe(0.0021);
    expect(meter.totals().billedInr).toBeCloseTo(0.0042, 10);
    // A task with no calls was billed nothing.
    expect(new UsageMeter().totals().billedInr).toBe(0);
  });
});
