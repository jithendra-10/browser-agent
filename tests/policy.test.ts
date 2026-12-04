import type { ClientLLM } from "@browserbasehq/stagehand";
import { describe, expect, it } from "vitest";
import { isAllowedUrl, isIrreversible } from "../src/agent/policy.js";
import { withRedaction } from "../src/agent/redacting-llm.js";
import { containsSecret, pick, redact, runVariables } from "../src/agent/variables.js";

describe("domain allowlist", () => {
  const hosts = ["127.0.0.1"];
  it("allows only the store", () => {
    expect(isAllowedUrl("http://127.0.0.1:4100/cart", hosts)).toBe(true);
    expect(isAllowedUrl("about:blank", hosts)).toBe(true);
    expect(isAllowedUrl("https://evil.example/", hosts)).toBe(false);
    expect(isAllowedUrl("chrome-error://chromewebdata/", hosts)).toBe(false);
    expect(isAllowedUrl("file:///etc/passwd", hosts)).toBe(false);
    expect(isAllowedUrl("not a url", hosts)).toBe(false);
  });
});

describe("irreversible actions", () => {
  const review = "http://127.0.0.1:4100/checkout/review";
  const act = (description: string, method = "click") => ({ selector: "x", description, method });

  it("flags order placement by wording", () => {
    expect(isIrreversible(act("Place order button"), "http://127.0.0.1/cart")).toBe(true);
    expect(isIrreversible(act("Complete purchase"), "http://127.0.0.1/x")).toBe(true);
    expect(isIrreversible(act("Pay now"), "http://127.0.0.1/x")).toBe(true);
  });

  it("flags any click on the review page even when the button was renamed", () => {
    expect(isIrreversible(act("Big green button"), review)).toBe(true);
    expect(isIrreversible(act("Edit cart link"), review)).toBe(false);
    expect(isIrreversible(act("scroll", "scrollTo"), review)).toBe(false);
  });

  it("leaves ordinary steps alone", () => {
    expect(isIrreversible(act("Add to cart button"), "http://127.0.0.1/products/x")).toBe(false);
    expect(isIrreversible(act("Continue to payment"), "http://127.0.0.1/checkout")).toBe(false);
    expect(isIrreversible(act("Apply promo code"), "http://127.0.0.1/cart")).toBe(false);
  });
});

describe("secrets", () => {
  const vars = runVariables("a@example.test", { STORE_TEST_CARD_CVC: "123" } as NodeJS.ProcessEnv);

  it("redacts card values as whole tokens only", () => {
    expect(redact("StaticText: 4242424242424242", vars)).toBe("StaticText: %cardNumber%");
    expect(redact("[0-123] textbox: CVC\n  [0-9] StaticText: 123", vars)).toBe(
      "[0-123] textbox: CVC\n  [0-9] StaticText: %cardCvc%",
    );
    expect(redact("costs $123.00, 1123 tokens", vars)).toBe("costs $123.00, 1123 tokens");
    expect(redact("expires 12/34", vars)).toBe("expires %cardExpiry%");
    // Not secret: the email stays readable.
    expect(redact("a@example.test", vars)).toBe("a@example.test");
    expect(containsSecret('"input":1123', "123")).toBe(false);
  });

  it("picks only declared variables and refuses unknown ones", () => {
    expect(Object.keys(pick(vars, ["email", "cardNumber"]))).toEqual(["email", "cardNumber"]);
    expect(() => pick(vars, ["nope"])).toThrow(/%nope%/);
  });

  it("scrubs requests at the model boundary", async () => {
    let seen = "";
    const inner = {
      generate: async (req: unknown) => {
        seen = JSON.stringify(req);
        return {};
      },
    } as unknown as ClientLLM;
    await withRedaction(inner, vars).generate({
      systemPrompt: "sys",
      messages: [
        {
          role: "user",
          content: { type: "text", text: "[0-5] textbox: Card number\n  [0-6] StaticText: 4242424242424242" },
        },
        { role: "user", content: [{ type: "text", text: "cvc 123 here" }] },
      ],
      responseFormat: { type: "json_schema", name: "Observation", schema: {} },
    } as unknown as Parameters<ClientLLM["generate"]>[0]);
    expect(seen).not.toContain("4242424242424242");
    expect(seen).toContain("%cardNumber%");
    expect(seen).toContain("cvc %cardCvc% here");
  });
});
