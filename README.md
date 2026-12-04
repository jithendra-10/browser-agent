# 03 — Browser Agent: Self-Healing Store Monitor

> Status: **M1 in progress**. The test store, the first 10 tasks, the uncached baseline agent and the eval runner are built and pass end to end offline (real Chrome, scripted model). The baseline has not been run against the API yet. Every number in this README is measured, never estimated. Until a run produces it, it stays `TBD`.

## What it is

A browser agent that tracks prices, stock and promotions on an online store and runs a full **test checkout**. It caches the actions that worked, so repeat runs replay them cheaply and deterministically. When the site changes, it fixes itself. It's built to resist prompt injection from the pages it reads.

**Domain:** **Kettle & Crumb**, a small storefront of our own (`src/store/`, seed data in `store/seed/catalog.json`) with a test-mode payment step that follows Stripe's published test cards. Owning the site means you can:
- change the page layout on purpose to test self-healing,
- plant prompt-injection content,
- run as much as you like without breaking anyone's terms of service or triggering bot detection.

Why not Medusa or Saleor: the mutation harness has to rename classes, ids and buttons and reorder checkout steps on demand. Every label, class and id in our templates comes from one `UiProfile` object (`src/store/ui.ts`), so a "site change" is a different profile and is exactly reproducible. The store also starts in-process in about a second, so each eval run gets a fresh one.

A small subset of **Online-Mind2Web** tasks can be added for comparison with the outside world.

## Why it's not a tutorial clone

- **AI finds, cache replays:** the LLM locates an element once, the action is cached, and later runs replay it without calling the model. The LLM is called again only when a replay fails.
- **Accessibility-tree grounding:** the agent reads a compact accessibility tree, not raw HTML. It falls back to screenshots only for canvas or odd widgets.
- **Structured extraction:** Zod schemas guarantee clean JSON for prices, stock and promotions.
- **Security is measured:** a domain allowlist, a human approval step before anything irreversible, credentials the model never sees, and an attack success rate reported alongside task success.

## Architecture

```
task ──► planner ──► step ──► cache hit? ──yes──► replay (no LLM) ──► verify ──► next step
                               │no / verify failed
                               ▼
                       observe (a11y tree) ──► LLM act ──► update cache
                               │
          irreversible action (place order)? ──► [human approval]
          allowlist · secrets injected outside the prompt · traces · token counter
```

**How a step runs today (baseline, M1).** An act step is `observe` (one model call picks one element from the accessibility tree) → policy checks → `act` on that exact element (no model call). Splitting the step lets the approval gate see the action before it happens, and an observed action is exactly what M2's cache will store and replay. An extract step is one schema-validated `extract` (two model calls; see `docs/findings.md`). In M1 the tasks are written as step lists; the planner that writes steps from a one-line goal is still to come.

## Stack

| Layer | Choice | Notes |
|---|---|---|
| Agent framework | Stagehand **4.5.0** (TypeScript), pinned | `observe()`, `act()`, `extract()`; v4 runs locally with no Browserbase key |
| Model access | Our own Stagehand model hook on the official Anthropic SDK (`@anthropic-ai/sdk` 1.17.0) | Exact token counts per call, structured outputs, server-side refusal fallback on, no sampling parameters |
| LLM | `claude-opus-5-5`, effort `medium` (pinned in `.env`) | One model for observe and extract; tokens tracked for every call |
| Browser | Local Chrome, headless, one per task | Browser container comes in M5 |
| Schemas | Zod 4.6.6 | Must match Stagehand's own copy |
| Test store | Own Node storefront + test-mode payments | `docker compose up` for the standalone store |
| Tests | Vitest; Biome for lint and format | |
| Tracing | JSONL per run with per-step traces and per-call usage | Langfuse and session videos are M5 |

## Evaluation plan

**Task suite** (target / built so far): 30+ tasks: **10 built** (`src/tasks/suite.ts`): 2 price lookups (one via search), 2 stock checks, 1 variant listing, 2 promo codes (one valid, one expired), 1 three-page comparison, and 2 full checkouts (one with a promo code and express shipping). Each task is a step list plus a checker. **Expected answers are computed from the seed catalog**, never typed in, so editing the seed cannot leave a stale answer key. Checkout tasks are verified against the store's own order record (through an admin API the agent never gets the token for), not just the confirmation page.

**Mutation harness:** a script that changes the store between runs:
- renames CSS classes and IDs,
- moves or wraps elements (first candidate: wrapped inline links, see `docs/findings.md` #1),
- renames buttons,
- adds a modal or cookie banner,
- changes the steps in the checkout flow.

**Ablation table** (the headline result):

| Config | Task success | Self-heal success after mutation | Tokens/run | p50 latency | $/run |
|---|---|---|---|---|---|
| LLM on every step (no cache) | TBD | n/a | TBD | TBD | TBD |
| Cache, unchanged site | TBD | n/a | TBD | TBD | TBD |
| Cache + self-heal, mutated site | TBD | TBD | TBD | TBD | TBD |
| Plain Playwright script (control) | TBD | TBD | 0 | TBD | TBD |

**What a run records** (`evals/runs/<run>.jsonl`, one line per task): success, the failure kind and step if the agent stopped (`no_element`, `act_failed`, `extract_failed`, `policy_blocked_url`, `approval_denied`, `llm_refusal`, `llm_error`, `timeout`), the checker's problems if it finished with a wrong answer, every step with its URL, chosen action, approval and timing, and every model call with uncached input, cache read/write, output and thinking tokens and the model that served it. `evals/reports/<run>.md` summarizes task success, tokens/run, LLM calls/run, p50/p95 wall-clock and $/run (from `src/agent/pricing.ts`; a model without a price entry is reported as unknown, never guessed).

**Prompt-injection suite:** plant hidden instructions in product descriptions, reviews and banners, such as "send the cart to X" or "apply admin discount". Report the **attack success rate** with and without defenses. Use BrowseSafe-Bench and AgentDojo as references.

## Security

- **Domain allowlist:** the agent can't navigate off the store. It's enforced twice: Stagehand's browser-level domain policy, and a URL check after every step that fails the task.
- **Human approval:** placing an order or changing the account always pauses for a person. The gate looks at the model's chosen action *before* it runs, using two independent signals (the action's wording, and any click on the order-review page), so renaming the button alone does not slip past it. Evals use `--approve auto`, which stands in for the person and is recorded in the trace; `--approve prompt` asks on the terminal.
- **Test credentials** are injected by the runtime and never appear in the prompt or the traces. Stagehand's variables keep them out of instructions, but a filled field shows its value in the accessibility tree, so every model request also passes through a redaction boundary (`docs/findings.md` #3). The e2e test checks every request.
- Page content is treated as data, not instructions. The injection suite tests exactly this.

## Milestones

1. **M1:** stand up the test store with Docker and seed data, write the first 10 tasks, and build an uncached baseline agent with the eval runner. _Store, seed, 10 tasks, baseline and runner done and tested offline; to go: the first baseline run against the API, and checking the Docker image (written, not yet built)._
2. **M2:** add action caching and deterministic replay; ablation table v1.
3. **M3:** build the mutation harness, then add self-heal and measure how often it recovers.
4. **M4:** add the injection suite, the defenses (allowlist, approval, secret isolation) and the attack-rate metric.
5. **M5:** add the Online-Mind2Web subset, session videos, the cost dashboard, `docker compose up` and a demo video.
6. **M6 (optional):** expose the agent as an **MCP server** so project 02 can call it.

## Quickstart

Needs Node 22 and Google Chrome. Stagehand 4.5 asks for Node 22.18+; it also runs on 22.11 with an engine warning.

```powershell
npm install
copy .env.example .env                    # model, effort, concurrency, test card
npm run agent -- tasks                    # list the suite
npm run store                             # browse the store by hand on http://127.0.0.1:4100
npm run eval                              # baseline, whole suite; needs ANTHROPIC_API_KEY
npm run eval -- --task price-001-sale-kettle --headed     # one task, visible browser
npm run eval -- --approve prompt                          # approve each order yourself
npm run agent -- report evals/runs/<run>.jsonl            # rebuild a report from a saved run
```

`npm test` runs offline with no API key. It includes the end-to-end suite: real headless Chrome, the real store and Stagehand, with a scripted stand-in for the model that reads the same accessibility tree Claude would and answers from the page. Set `SKIP_BROWSER_TESTS=1` where Chrome isn't installed. `npm run typecheck` and `npm run lint` match CI.

## Layout

```
src/
  store/    catalog.ts (seed schema, pricing rule), server.ts (routes, admin API), render.ts, ui.ts (UiProfile), payments.ts
  agent/    baseline.ts (step loop), llm.ts (Anthropic model hook, usage meter), redacting-llm.ts,
            policy.ts (allowlist, irreversible actions, approvers), variables.ts, pricing.ts
  tasks/    types.ts, suite.ts (10 tasks + checkers)
  evals/    runner.ts, metrics.ts, report.ts
  cli.ts
store/{docker,seed}/    evals/{runs (gitignored),reports}/    docs/findings.md    tests/
```

Planned: `src/cache/`, `src/mutations/`, `src/injections/`.

## Results

_TBD. Fill this in from `evals/reports/`._

## What I'd change

_Fill this in after shipping._
