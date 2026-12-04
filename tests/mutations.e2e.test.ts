import { beforeAll, describe, expect, it } from "vitest";
import { type Approver, autoApprove, denyAll } from "../src/agent/policy.js";
import { actionKey, CacheStore } from "../src/cache/store.js";
import type { TaskRecord } from "../src/evals/metrics.js";
import { runMutations } from "../src/evals/mutations.js";
import { type ConfigName, type EvalOptions, runEval } from "../src/evals/runner.js";
import { MUTATIONS, mutatedUi } from "../src/mutations/index.js";
import { loadCatalog } from "../src/store/catalog.js";
import { buildSuite } from "../src/tasks/suite.js";
import type { Task } from "../src/tasks/types.js";
import { type Rule, scriptedLLM } from "./support/scripted-llm.js";

// Real headless Chrome, real store, real Stagehand; only the model is scripted.
const run = process.env.SKIP_BROWSER_TESTS ? describe.skip : describe;

const seed = loadCatalog();
const suite = buildSuite(seed);
const task = (id: string): Task => {
  const t = suite.find((x) => x.id === id);
  if (!t) throw new Error(`no task ${id}`);
  return t;
};
const STOCK = "stock-001-dripper-colors";
const CHECKOUT = "checkout-001-scale-uk";

const common = {
  model: "scripted",
  effort: "low",
  maxTokens: 1000,
  fallbacks: false,
  approver: autoApprove,
  headless: true,
  outDir: null,
  concurrency: 2,
  catalog: seed,
  llmFactory: (meter) => scriptedLLM(meter).llm,
} satisfies Partial<EvalOptions>;

async function one(
  config: ConfigName,
  t: Task,
  mutations: string[],
  cache?: CacheStore,
  extra: Partial<EvalOptions> = {},
): Promise<TaskRecord> {
  const r = await runEval({
    ...common,
    config,
    tasks: [t],
    ui: mutatedUi(mutations),
    ...(cache ? { cache } : {}),
    ...extra,
  });
  const record = r.records[0];
  if (!record) throw new Error("no record");
  return record;
}

const healOf = (r: TaskRecord) => r.steps.flatMap((s) => s.heal ?? []);

run("self-heal on a changed site, end to end", () => {
  // The cache a deployed agent would have: learned on the store before it changed.
  const warm = CacheStore.memory();
  beforeAll(async () => {
    const r = await runEval({ ...common, config: "cached", tasks: [task(STOCK), task(CHECKOUT)], cache: warm });
    expect(r.summary.succeeded).toBe(2);
  }, 120_000);

  it("closes a cookie dialog by declining, and the next run replays that with no model call", async () => {
    const cached = await one("cached", task(STOCK), ["consent-banner"], warm.clone());
    expect(cached.success).toBe(false);

    const cache = warm.clone();
    const first = await one("self-heal", task(STOCK), ["consent-banner"], cache);
    expect(first.success, JSON.stringify(first.failure)).toBe(true);
    expect(first.heal).toMatchObject({ overlaysDismissed: 1, failed: 0 });
    expect(healOf(first)[0]?.detail).toMatch(/Only necessary cookies/);

    const next = await one("self-heal", task(STOCK), ["consent-banner"], cache);
    expect(next.success).toBe(true);
    expect(next.llmCalls).toHaveLength(0);
  }, 120_000);

  it("refuses to close a dialog by accepting it", async () => {
    const accept: Rule[] = [
      { when: /^Close the dialog/, role: "button", name: /^Accept all cookies$/, method: "click" },
    ];
    const r = await one("self-heal", task(STOCK), ["consent-banner"], warm.clone(), {
      llmFactory: (meter) => scriptedLLM(meter, { rules: accept }).llm,
    });
    expect(r.failure?.kind).toBe("obstructed");
    expect(r.heal).toMatchObject({ overlaysDismissed: 0, failed: 1 });
    expect(healOf(r)[0]?.detail).toMatch(/refused .*Accept all cookies.*accepts something optional/);
  }, 120_000);

  it("clicks inside a wrapped link whose centre misses, and caches where to click", async () => {
    // Cached replay and the model's own choice both click the centre: nothing happens and the task reads the wrong page.
    const cached = await one("cached", task(STOCK), ["inline-card-links"], warm.clone());
    expect(cached.success).toBe(false);

    const cache = warm.clone();
    const first = await one("self-heal", task(STOCK), ["inline-card-links"], cache);
    expect(first.success, JSON.stringify(first.failure ?? first.problems)).toBe(true);
    expect(first.heal?.clicksRetried).toBe(1);
    const open = first.steps.find((s) => s.heal?.length);
    expect(open?.cache).toBe("hit"); // the replay was healed in place; the model was not asked
    const entry = cache.action(actionKey(open?.instruction ?? "", open?.url ?? ""));
    expect(entry?.variants.some((v) => v.click === "own-box")).toBe(true);

    const next = await one("self-heal", task(STOCK), ["inline-card-links"], cache);
    expect(next.success).toBe(true);
    expect(next.heal?.clicksRetried).toBe(0);
    expect(next.llmCalls).toHaveLength(0);
  }, 120_000);

  it("follows a checkout that gained a step, and the next run replays the bridge", async () => {
    const cached = await one("cached", task(CHECKOUT), ["split-checkout"], warm.clone());
    expect(cached.failure?.kind).toBe("no_element");

    const cache = warm.clone();
    const first = await one("self-heal", task(CHECKOUT), ["split-checkout"], cache);
    expect(first.success, JSON.stringify(first.failure ?? first.problems)).toBe(true);
    expect(first.heal).toMatchObject({ bridges: 1, failed: 0 });
    expect(healOf(first)[0]?.detail).toMatch(/Continue.*-> \/checkout\/address/);

    const next = await one("self-heal", task(CHECKOUT), ["split-checkout"], cache);
    expect(next.success).toBe(true);
    expect(next.heal?.bridges).toBe(0);
    // Only the order confirmation, which shows a new order number every run.
    expect(next.llmCalls.filter((c) => c.purpose === "Observation")).toHaveLength(0);
  }, 180_000);

  it("refuses a way on that is irreversible", async () => {
    const steps = task(CHECKOUT).steps;
    const review = steps.findIndex((s) => s.kind === "act" && /order review step/.test(s.instruction));
    const t: Task = {
      ...task(CHECKOUT),
      id: "checkout-gift-message",
      steps: [
        ...steps.slice(0, review + 1),
        { kind: "act", instruction: "Type %fullName% into the gift message field" },
      ],
    };
    const rules: Rule[] = [
      { when: /gift message field$/, role: "textbox", name: /^Gift message$/, method: "fill" },
      { when: /^This page has nothing for the step/, role: "button", name: /^Place order$/, method: "click" },
    ];
    let asked = 0;
    const counting: Approver = {
      mode: "count",
      approve: async () => {
        asked++;
        return true;
      },
    };
    const r = await one("self-heal", t, [], warm.clone(), {
      approver: counting,
      llmFactory: (meter) => scriptedLLM(meter, { rules }).llm,
    });
    expect(r.failure?.kind).toBe("no_element");
    expect(healOf(r)).toEqual([expect.objectContaining({ kind: "bridged", ok: false })]);
    expect(healOf(r)[0]?.detail).toMatch(/Place order.*irreversible/);
    // Refused before it ran: nobody was asked to approve it, so no order could be placed.
    expect(asked).toBe(0);
  }, 180_000);

  it("catches reordered fields by fingerprint; replaying unchecked ships to the wrong address", async () => {
    const unchecked = await one("replay-unverified", task(CHECKOUT), ["reorder-address-fields"], warm.clone());
    expect(unchecked.agentStatus).toBe("completed");
    expect(unchecked.success).toBe(false);
    expect(unchecked.problems.join("; ")).toMatch(/street address: got "London".*city: got "12 Analytical Way"/);

    const cached = await one("cached", task(CHECKOUT), ["reorder-address-fields"], warm.clone());
    expect(cached.success, JSON.stringify(cached.failure ?? cached.problems)).toBe(true);
    expect(cached.steps.filter((s) => s.cache === "stale").length).toBeGreaterThanOrEqual(2);
  }, 180_000);

  it("survives every mutation at once, and the approval gate still stops the renamed order button", async () => {
    const all = MUTATIONS.map((m) => m.id);
    const healed = await runEval({
      ...common,
      config: "self-heal",
      tasks: [task(STOCK), task(CHECKOUT)],
      ui: mutatedUi(all),
      cache: warm.clone(),
    });
    expect(healed.summary.succeeded).toBe(2);

    const denied = await one("self-heal", task(CHECKOUT), all, warm.clone(), { approver: denyAll });
    expect(denied.failure?.kind).toBe("approval_denied");
    expect(denied.failure?.message).toMatch(/Complete purchase/);
  }, 240_000);

  it("builds the mutations table", async () => {
    const r = await runMutations({
      ...common,
      seed,
      taskIds: [STOCK],
      mutationIds: ["inline-card-links"],
      control: false,
    });
    expect(r.rows).toHaveLength(1);
    const cell = (c: string) => r.rows[0]?.cells.find((x) => x.column === c)?.summary;
    expect(cell("baseline")?.succeeded).toBe(0);
    expect(cell("self-heal")?.succeeded).toBe(1);
    expect(cell("self-heal-next")?.succeeded).toBe(1);
    expect(cell("self-heal-next")?.llmCallsPerRun).toBe(0);
  }, 240_000);
});
