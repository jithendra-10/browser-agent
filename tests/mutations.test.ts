import { describe, expect, it } from "vitest";
import { addHeal, bridgeInstruction, emptyHealStats, looksLikeAcceptance } from "../src/agent/heal.js";
import { actionKey, CacheStore } from "../src/cache/store.js";
import type { Summary } from "../src/evals/metrics.js";
import { COLUMNS, type MutationCell, renderMutations } from "../src/evals/mutations.js";
import { CONFIGS, configTraits } from "../src/evals/runner.js";
import { MUTATIONS, mutatedUi, mutation } from "../src/mutations/index.js";
import { DEFAULT_UI } from "../src/store/ui.js";

describe("mutation harness", () => {
  it("has uniquely named mutations, each with a change and an expectation", () => {
    expect(new Set(MUTATIONS.map((m) => m.id)).size).toBe(MUTATIONS.length);
    for (const m of MUTATIONS) {
      expect(m.change.length, m.id).toBeGreaterThan(10);
      expect(m.expect.length, m.id).toBeGreaterThan(10);
    }
  });

  it("changes a copy of the profile, never DEFAULT_UI itself", () => {
    const before = JSON.stringify(DEFAULT_UI);
    for (const m of MUTATIONS) expect(JSON.stringify(m.apply(DEFAULT_UI)), m.id).not.toBe(before);
    expect(JSON.stringify(DEFAULT_UI)).toBe(before);
  });

  it("stacks mutations and names the result after them", () => {
    const ui = mutatedUi(["consent-banner", "split-checkout", "rename-buttons"]);
    expect(ui.name).toBe("default+consent-banner+split-checkout+rename-buttons");
    expect(ui.layout).toMatchObject({ consentBanner: true, splitCheckout: true });
    expect(ui.labels.placeOrder).toBe("Complete purchase");
  });

  it("rejects an unknown mutation by name", () => {
    expect(() => mutation("nope")).toThrow(/unknown mutation: nope/);
  });
});

describe("self-heal rules", () => {
  it("treats accepting or signing up as no way to close a dialog", () => {
    for (const s of ["Accept all cookies", "I agree", "Allow all", "Sign up for 10% off", "Subscribe"])
      expect(looksLikeAcceptance(s), s).toBe(true);
    for (const s of ["Only necessary cookies", "Reject all", "Decline", "Close", "No thanks"])
      expect(looksLikeAcceptance(s), s).toBe(false);
  });

  it("asks for a way on that names the step and rules out irreversible choices", () => {
    const q = bridgeInstruction("Type %fullName% into the full name field");
    expect(q).toContain('"Type %fullName% into the full name field"');
    expect(q).toMatch(/Never choose anything that places an order, pays, deletes, or signs up/);
  });

  it("counts repairs by kind, and failed ones apart", () => {
    const s = emptyHealStats();
    addHeal(s, { kind: "overlay_dismissed", ok: true, detail: "" });
    addHeal(s, { kind: "click_retried", ok: true, detail: "" });
    addHeal(s, { kind: "bridged", ok: true, detail: "" });
    addHeal(s, { kind: "bridged", ok: false, detail: "" });
    expect(s).toEqual({ overlaysDismissed: 1, clicksRetried: 1, bridges: 1, failed: 1 });
  });
});

describe("configs", () => {
  it("differ in exactly one property each from the cached config", () => {
    expect(CONFIGS).toEqual(["baseline", "cached", "replay-unverified", "self-heal"]);
    expect(configTraits("baseline")).toEqual({ cache: false, verifyReplays: true, heal: false });
    expect(configTraits("cached")).toEqual({ cache: true, verifyReplays: true, heal: false });
    expect(configTraits("replay-unverified")).toEqual({ cache: true, verifyReplays: false, heal: false });
    expect(configTraits("self-heal")).toEqual({ cache: true, verifyReplays: true, heal: true });
  });

  it("gives each run its own copy of a cache", () => {
    const warm = CacheStore.memory();
    const s = warm.session();
    const key = actionKey("Open the cart", "http://x/");
    s.stageAction(key, "Open the cart", "http://x/", {
      action: { selector: "xpath=/a", description: "link Cart (0)", method: "click", arguments: [] },
      fingerprint: { tag: "a", type: "", role: "link", text: "cart (#)", label: "" },
      navigates: true,
      pathAfter: "/cart",
      learned: { calls: 1, tokens: 10, at: "2026-12-04T00:00:00Z" },
      hits: 0,
    });
    s.commit();
    const copy = warm.clone();
    copy.dropVariant(
      key,
      `xpath=/a\n${JSON.stringify({ tag: "a", type: "", role: "link", text: "cart (#)", label: "" })}`,
    );
    expect(copy.action(key)).toBeUndefined();
    expect(warm.action(key)?.variants).toHaveLength(1);
    expect(copy.file).toBeNull();
  });
});

describe("mutations report", () => {
  const summary = (config: string, succeeded: number, calls: number, extra: Partial<Summary> = {}): Summary => ({
    runId: `r-${config}`,
    config,
    site: "seed",
    ui: "default+split-checkout",
    model: "scripted",
    effort: "low",
    tasks: 2,
    succeeded,
    successRate: succeeded / 2,
    tokensPerRun: null,
    llmCallsPerRun: calls,
    costPerRunUsd: null,
    p50LatencyMs: null,
    p95LatencyMs: null,
    byCategory: {},
    failureKinds: succeeded === 2 ? {} : { no_element: 2 - succeeded },
    ...extra,
  });

  it("shows each column's result, the wrong answers and the repairs", () => {
    const cells: MutationCell[] = COLUMNS.map((column) => ({
      column,
      summary:
        column === "self-heal"
          ? summary(column, 2, 9, { heal: { overlaysDismissed: 0, clicksRetried: 0, bridges: 2, failed: 0 } })
          : column === "replay-unverified"
            ? summary(column, 1, 1, { failureKinds: { wrong_answer: 1 } })
            : summary(column, column === "self-heal-next" ? 2 : 0, 1),
      wrong: column === "replay-unverified" ? 1 : 0,
      records: [],
    }));
    const md = renderMutations({
      mutationsId: "m1",
      warm: summary("cached", 2, 1),
      warmCache: { actions: 30, variants: 31, extracts: 4 },
      rows: [{ mutation: { id: "split-checkout", change: "c", expect: "e" }, cells }],
    });
    expect(md).toContain(
      "| split-checkout | 0/2 · 1.0 calls | 0/2 · 1.0 calls | 1/2, **1 wrong** · 1.0 calls | 2/2 · 9.0 calls |",
    );
    expect(md).toContain("| split-checkout | no_element 2 | no_element 2 | wrong answer 1 | none |");
    expect(md).toContain("| split-checkout | 0 / 0 / 2 / 0 |");
    expect(md).toContain("30 steps (31 variants), 4 extraction answers");
  });
});
