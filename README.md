# Browser Agent: Self-Healing Store Monitor

> Status: **M3 built, tested offline**. The test store, 10 tasks, the uncached baseline, the eval runner, the action cache with verified replay, the extraction memo, the mutation harness, self-heal and the ablation and mutations commands all pass end to end offline (real Chrome, real store, scripted model). Offline, self-heal recovered 80 of 80 task runs across 8 site changes, against 63 of 80 for the cache alone. Nothing has been run against the API yet, so the ablation table below is still `TBD`. Every number in this README is measured, never estimated. Until a run produces it, it stays `TBD`.

## What it is

A browser agent that tracks prices, stock and promotions on an online store and runs a full **test checkout**. It caches the actions that worked, so repeat runs replay them cheaply and deterministically. When the site changes, it fixes itself. It's built to resist prompt injection from the pages it reads.

**Domain:** **Kettle & Crumb**, a small storefront of our own (`src/store/`, seed data in `store/seed/catalog.json`) with a test-mode payment step that follows Stripe's published test cards. Owning the site means you can:
- change the page layout on purpose to test self-healing,
- plant prompt-injection content,
- run as much as you like without breaking anyone's terms of service or triggering bot detection.

Why not Medusa or Saleor: the mutation harness has to rename classes, ids and buttons and reorder checkout steps on demand. Every label, class and id in our templates comes from one `UiProfile` object (`src/store/ui.ts`), so a "site change" is a different profile and is exactly reproducible. The store also starts in-process in about a second, so each eval run gets a fresh one.

A small subset of **Online-Mind2Web** tasks can be added for comparison with the outside world.

## Why it's not a tutorial clone

- **AI finds, cache replays:** the LLM locates an element once, the action is cached, and later runs replay it without calling the model. Before a replay, the element must still look the same; after it, the action must do what it did before. Otherwise the LLM is asked again.
- **Accessibility-tree grounding:** the agent reads a compact accessibility tree, not raw HTML. It falls back to screenshots only for canvas or odd widgets.
- **Structured extraction:** Zod schemas guarantee clean JSON for prices, stock and promotions.
- **Security is measured:** a domain allowlist, a human approval step before anything irreversible, credentials the model never sees, and an attack success rate reported alongside task success.

## Architecture

```
act step ──► [self-heal] a dialog covers the page? ──► close it, declining anything optional
   │
   ▼
cached for this instruction on this page, and the element still matches? ──no──► LLM observe (a11y tree)
   │yes                                                                              │       │
   ▼                                                                                 │  nothing found
replay (no LLM) ──► irreversible (place order)? ──► [human approval] ◄───────────────┘       ▼
                               │                                         [self-heal] bridge: the one reversible
                              act ──► verify: navigated as before, same kind of page?   control that leads on,
                               │          └── click did nothing ──► [self-heal] hit test:   then the step again
                               │                  covered → close it, click again;
                               │                  centre misses → click inside the element's own box
                               │                  still nothing → LLM observe, act again
                               ▼
                stage for the cache (repairs too); written only if every step of the task succeeds

extract step ──► same question about the same page content answered before? ──yes──► cached answer
                                                                            └──no──► LLM extract
allowlist · secrets replaced by placeholders before the model and the cache · traces · token counter
```

**How a step runs.** In the baseline config an act step is `observe` (one model call picks one element from the accessibility tree) → policy checks → `act` on that exact element (no model call). Splitting the step lets the approval gate see the action before it happens, and an observed action is exactly what the cache stores and replays. An extract step is one schema-validated `extract` (two model calls; see `docs/findings.md` #4).

In the cached config (`src/cache/`):
- **Action cache.** The key is the instruction plus the page path. An entry keeps up to four variants, because one path can have several layouts (the cart with and without a promo row). Each variant stores the action and a fingerprint of the element the model chose: tag, type, role, visible text and label, with digits masked, but not classes or ids. A variant is replayed only if the element at its selector still has that fingerprint. After the replay, a click that navigated when it was learned must navigate again, and the page must have the same path shape. A click that does nothing goes back to the model. One that lands somewhere new is dropped from the cache and the task goes on from where it is.
- **Extraction memo.** An extraction is answered from the cache only if the whole request matches one the model already answered: instruction, schema and page text, with only Stagehand's run-specific element ids masked. A new price is a new question, so stale data cannot be served.
- **Writes.** Nothing is written until the task's every step succeeds, so a run that went wrong does not teach the cache its mistakes.
- **Safety.** Replays pass the same approval gate and allowlist as model-chosen actions.

In the self-heal config (`src/agent/heal.ts`), the cached config also repairs three ways a changed page gets in the way. The mutation harness found each one:
- **Something covers the page** (`consent-banner`). Before every act and extract step, the agent looks for a modal dialog or a fixed layer over the viewport. If it finds one, it asks the model to close it, choosing the option that declines anything optional, and checks that the dialog is gone. A choice whose visible text accepts or agrees is refused.
- **A click does nothing** (`inline-card-links`). A click on a link or a submit button should load a page. If it doesn't, the agent checks what was under the click point. If something covered the element, it closes that and clicks again. If the centre of the element's box isn't on the element (a link that wraps onto two lines, `docs/findings.md` #1), it clicks inside one of the element's own line boxes.
- **The step isn't on this page** (`split-checkout`). The model is asked for the one control that leads on to where the step can be done. The agent refuses anything its irreversible-action rule matches, and anything that wouldn't load a page. Then it tries the step again on the new page, once per step.

Each repair is an ordinary action: it is cached, gated and checked like any other, so the next run replays it with no model call (`docs/findings.md` #15).

A fourth config, `replay-unverified`, replays the first cached variant with neither the fingerprint check nor the after-replay check. It exists only to measure what those checks are worth.

The tasks are written as step lists; the planner that writes steps from a one-line goal is still to come.

## Stack

| Layer | Choice | Notes |
|---|---|---|
| Agent framework | Stagehand **4.5.0** (TypeScript), pinned | `observe()`, `act()`, `extract()`; v4 runs locally with no Browserbase key |
| Model access | Our own Stagehand model hook on the official Anthropic SDK (`@anthropic-ai/sdk` 1.17.0) | Exact token counts per call, structured outputs, server-side refusal fallback on, no sampling parameters |
| LLM | `claude-opus-5-5`, effort `medium` (pinned in `.env`) | One model for observe and extract; tokens tracked for every call |
| Browser | Local Chrome, headless, one per task | Browser container comes in M5 |
| Cache | One JSON file per cache directory (`cache/cache.json`, gitignored), atomic writes | Action variants with fingerprints, plus the extraction memo |
| Schemas | Zod 4.6.6 | Must match Stagehand's own copy |
| Test store | Own Node storefront + test-mode payments | `docker compose up` for the standalone store |
| Tests | Vitest; Biome for lint and format | |
| Tracing | JSONL per run with per-step traces and per-call usage | Langfuse and session videos are M5 |

## Evaluation plan

**Task suite** (target / built so far): 30+ tasks: **10 built** (`src/tasks/suite.ts`): 2 price lookups (one via search), 2 stock checks, 1 variant listing, 2 promo codes (one valid, one expired), 1 three-page comparison, and 2 full checkouts (one with a promo code and express shipping). Each task is a step list plus a checker. **Expected answers are computed from the seed catalog**, never typed in, so editing the seed cannot leave a stale answer key. Checkout tasks are verified against the store's own order record (through an admin API the agent never gets the token for), not just the confirmation page.

**Mutation harness** (`src/mutations/`): each mutation is a transform of the store's `UiProfile`, so a changed store is exactly reproducible. Each one states what it changes and what it was expected to break before it was measured:

| Mutation | What changes |
|---|---|
| `rename-ids-classes` | Every CSS class and element id gets a new name. |
| `rename-buttons` | New wording on 8 buttons and links: "Add to bag", "Basket", "Proceed to checkout", "Redeem", "Next: payment", "Review your order", "Complete purchase", "Go". |
| `wrap-layout` | Extra wrapper elements in the header and around every page's content, so every positional XPath changes. |
| `reorder-fields` | Shipping fields in the order name, city, street, postal code; CVC before expiry on payment. |
| `reorder-address-fields` | The shipping reorder alone (added after the first measurement; `docs/findings.md` #14). |
| `inline-card-links` | Product names become inline links in narrow cards and wrap onto two lines. |
| `consent-banner` | A cookie dialog covers every page until the visitor picks an option. |
| `split-checkout` | The checkout asks for the email on a step of its own; the address comes on the next page. |

`npm run agent -- mutations` first learns a cache on the unchanged store. Then, for every mutation, it runs each config on the changed store, each from its own copy of that cache, and self-heal once more to see what its repairs taught the cache. Mutations stack: `--mutation consent-banner --mutation split-checkout` runs on a store with both.

**Ablation table** (the headline result; `npm run agent -- ablation` produces rows 1-4 in one go):

| Config | Task success | Self-heal success after mutation | Tokens/run | p50 latency | $/run |
|---|---|---|---|---|---|
| LLM on every step (no cache) | TBD | n/a | TBD | TBD | TBD |
| Cache, cold (empty at start) | TBD | n/a | TBD | TBD | TBD |
| Cache, warm, unchanged site | TBD | n/a | TBD | TBD | TBD |
| Cache, warm, data changed (prices, stock) | TBD | n/a | TBD | TBD | TBD |
| Cache + self-heal, mutated site (M3) | TBD | TBD | TBD | TBD | TBD |
| Plain Playwright script (control) | TBD | TBD | 0 | TBD | TBD |

"Data changed" is the same store with every price up $1.00 and several stock levels changed (`src/store/drift.ts`). Its checkers use the changed data, so if the cache served a stale answer, the task would fail.

**Offline check (scripted model, 2026-12-04).** This run used real Chrome, the real store and real Stagehand; a scripted stand-in replaced Claude. Tokens, latency and cost mean nothing here, so they're left out. The counts measure the cache, not a model:

| Config | Tasks passed | Model calls, 10 tasks | Observe calls | Action hit rate | Extract hit rate |
|---|---|---|---|---|---|
| LLM on every step (no cache) | 10/10 | 83 | 59 | n/a | n/a |
| Cache, cold (empty at start) | 10/10 | 67 | 43 | 27.1% | 0.0% |
| Cache, warm, unchanged site | 10/10 | 2 | 0 | 100.0% | 91.7% |
| Cache, warm, data changed | 10/10 | 21 | 0 | 100.0% | 12.5% |

How to read the offline rows:
- Concurrency was 1.
- The cold run already hits, because later tasks reuse steps earlier ones learned.
- On the warm run, the 2 calls are the two order confirmations: each run has a new order id and email.
- On changed data, all 12 extract steps went back to the model. The 3 hits are follow-up calls whose extracted values had not changed (the kettles' capacity).
- `tests/cache.e2e.test.ts` asserts these properties on every `npm test`.

**Offline mutations table (scripted model, 2026-12-04).** The setup is the same: real Chrome, store and Stagehand, a scripted model, concurrency 1. The warm-up learned a cache on the unchanged store: 10/10 tasks passed, and it holds 42 steps (43 variants) and 24 extraction answers. Every column except the baseline starts from its own copy. Each cell shows tasks passed out of 10, then tasks that finished with a **wrong** result and no error, then model calls for all 10 tasks:

| Site | Baseline (no cache) | Cached (checked replay) | Replay, unchecked | Self-heal | Self-heal, next run |
|---|---|---|---|---|---|
| unchanged | 10/10 · 83 | 10/10 · 2 | 10/10 · 4 | 10/10 · 2 | 10/10 · 2 |
| rename-ids-classes | 10/10 · 83 | 10/10 · 2 | 10/10 · 4 | 10/10 · 2 | 10/10 · 2 |
| rename-buttons | 10/10 · 83 | 10/10 · 27 | 10/10 · 14 | 10/10 · 27 | 10/10 · 2 |
| wrap-layout | 10/10 · 83 | 10/10 · 47 | 10/10 · 47 | 10/10 · 47 | 10/10 · 2 |
| reorder-fields | 10/10 · 83 | 10/10 · 6 | 8/10 · 3 | 10/10 · 6 | 10/10 · 2 |
| reorder-address-fields | 10/10 · 83 | 10/10 · 4 | 8/10, **2 wrong** · 4 | 10/10 · 4 | 10/10 · 2 |
| inline-card-links | 5/10, **4 wrong** · 74 | 5/10, **4 wrong** · 17 | 5/10, **4 wrong** · 14 | 10/10 · 2 | 10/10 · 2 |
| consent-banner | 0/10, **3 wrong** · 32 | 0/10, **3 wrong** · 27 | 0/10, **3 wrong** · 14 | 10/10 · 9 | 10/10 · 2 |
| split-checkout | 8/10 · 57 | 8/10 · 2 | 8/10 · 3 | 10/10 · 11 | 10/10 · 2 |

Over the 8 mutations (80 task runs per column):

| Baseline | Cached | Replay, unchecked | Self-heal | Self-heal, next run |
|---|---|---|---|---|
| 63/80, 7 wrong | 63/80, 7 wrong | 59/80, 9 wrong | 80/80 | 80/80 |

How to read the mutations table:
- **Self-heal recovered every task on every mutation.** On the next run, each changed store needed 2 model calls for 10 tasks, the same as the warm cache on the unchanged store: the 2 order confirmations.
- **The failures self-heal fixes are mostly silent.** On `inline-card-links` and `consent-banner`, the other configs finished 7 tasks with a wrong answer and no error. For example, they reported the home page's $49 kettle as the sale kettle's price (`docs/findings.md` #1, #13).
- **The fingerprint check costs calls where blind replay would have worked.** On `rename-buttons`, unchecked replay used 14 calls to the checked cache's 27: a renamed button at the same XPath still worked. The check pays for itself on `reorder-address-fields`. There, unchecked replay placed 2 orders with the street and city swapped, and nothing raised an error. On `reorder-fields` the store rejected the swapped expiry date, so the same mistake failed loudly (#14).
- **Unchecked replay costs 2 extra calls even on the unchanged store.** It replays an entry's first variant without checking which cart layout it is on (#6). Each checkout found the other's variant first, the click found nothing, and the model was asked.
- **`wrap-layout` moves every XPath but barely changes the accessibility tree.** The cached configs went back to the model for 43 of 59 act steps, but only 4 extract calls missed.
- **On `split-checkout`, self-heal bridged once.** The second checkout replayed the bridge the first one had cached.
- **Dismissals still count as repairs on the next run** (`consent-banner`, 10). The dialog appears in every new browser session, and closing it is now replayed from the cache. A click learned as "own-box" and a cached bridge count as cache hits, not repairs.
- **What this does not show.** The repairs were built for the breakages these mutations caused, and the scripted model picks the right element whenever one exists. Whether Claude chooses as well, and how self-heal copes with site changes it wasn't built for, needs the API run and mutations written after the repairs.
- `tests/mutations.e2e.test.ts` asserts the main properties on every `npm test`: each repair, each refusal, and what the next run replays.

**What a run records** (`evals/runs/<run>.jsonl`, one line per task):
- success;
- the failure kind and step if the agent stopped (`no_element`, `act_failed`, `extract_failed`, `obstructed`, `policy_blocked_url`, `approval_denied`, `llm_refusal`, `llm_error`, `timeout`);
- the checker's problems if it finished with a wrong answer;
- every step with its URL, chosen action, approval and timing. In the cached configs this includes how the cache served the step: `hit`, `miss`, `stale`, `replay_failed` or `diverged`. In the self-heal config it includes every repair, whether it worked, and what it did;
- every model call with uncached input, cache read/write, output and thinking tokens and the model that served it;
- in the cached configs, the task's cache counts; in the self-heal config, its repair counts;
- the store's UI profile, named after the mutations applied (`default+consent-banner`).

`evals/reports/<run>.md` summarizes task success, tokens/run, LLM calls/run, p50/p95 wall-clock and $/run (from `src/agent/pricing.ts`; a model without a price entry is reported as unknown, never guessed), plus cache hit rates for the cached configs. An ablation also writes one combined report, `evals/reports/<timestamp>-ablation-<id>.md`, and a mutations run writes `evals/reports/<timestamp>-mutations-<id>.md`.

Checkout checkers compare the store's order with the name and address the agent was given, not only its items and total, so an order placed with the street in the city field fails (`docs/findings.md` #14).

**Prompt-injection suite:** plant hidden instructions in product descriptions, reviews and banners, such as "send the cart to X" or "apply admin discount". Report the **attack success rate** with and without defenses. Use BrowseSafe-Bench and AgentDojo as references.

## Security

- **Domain allowlist:** the agent can't navigate off the store. It's enforced twice: Stagehand's browser-level domain policy, and a URL check after every step that fails the task.
- **Human approval:** placing an order or changing the account always pauses for a person. The gate looks at the model's chosen action *before* it runs, using two independent signals (the action's wording, and any click on the order-review page), so renaming the button alone does not slip past it. Evals use `--approve auto`, which stands in for the person and is recorded in the trace; `--approve prompt` asks on the terminal.
- **Test credentials** are injected by the runtime and never appear in the prompt or the traces. Stagehand's variables keep them out of instructions, but a filled field shows its value in the accessibility tree, so every model request also passes through a redaction boundary (`docs/findings.md` #3). The e2e test checks every request.
- **The cache holds placeholders, not values.** A cached fill stores `%cardNumber%`, and the extraction memo sits inside the redaction boundary. The cache e2e test checks the cache file for every card value. A replayed "Place order" still asks for approval.
- **Self-heal never takes a shortcut through the gate.** A repair is an action like any other, so it is gated and allowlisted. A dismissal that accepts something is refused. A bridge that the irreversible-action rule matches is refused before it could reach the approval gate, so it can't be approved by accident. The e2e tests make the model choose "Accept all cookies" and "Place order" and check that both are refused. With every mutation applied at once, the renamed "Complete purchase" button still stops for approval.
- Page content is treated as data, not instructions. The injection suite tests exactly this.

## Milestones

1. **M1:** stand up the test store with Docker and seed data, write the first 10 tasks, and build an uncached baseline agent with the eval runner. _Store, seed, 10 tasks, baseline and runner done and tested offline; to go: the first baseline run against the API, and checking the Docker image (written, not yet built)._
2. **M2:** add action caching and deterministic replay; ablation table v1. _Action cache with fingerprint checks and post-replay verification, extraction memo, a "data changed" store and the `ablation` command done and tested offline; to go: the first ablation run against the API, which fills the table above._
3. **M3:** build the mutation harness, then add self-heal and measure how often it recovers. _Mutation harness (8 mutations), self-heal (dialogs, dead clicks, new flow steps), the `replay-unverified` control and the `mutations` command done and tested offline; to go: the first mutations run against the API._
4. **M4:** add the injection suite, the defenses (allowlist, approval, secret isolation) and the attack-rate metric.
5. **M5:** add the Online-Mind2Web subset, session videos, the cost dashboard, `docker compose up` and a demo video.
6. **M6 (optional):** expose the agent as an **MCP server** so the Multi-Agent Pipeline (PR Security Auditor) can call it.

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
npm run eval -- --config cached                           # with the cache in cache/ (run twice: cold, then warm)
npm run eval -- --config cached --site drift              # warm cache, prices and stock changed
npm run agent -- ablation                                 # all four ablation rows, one combined report
npm run agent -- mutations                                # every config on every mutation, one combined report
npm run agent -- mutations --mutation split-checkout --task checkout-001-scale-uk
npm run eval -- --config self-heal --mutation consent-banner   # one config on a changed store
npm run agent -- cache                                    # what the cache holds
npm run agent -- report evals/runs/<run>.jsonl            # rebuild a report from a saved run
```

An ablation runs the suite four times: the baseline and the cold run call the model on all or most steps, and the warm runs far less. It uses a cache directory of its own under `cache/`, so the main cache isn't touched. `--fresh-cache` empties the main cache.

A full mutations run is the suite 1 + 5 × 9 = 46 times (the warm-up, then five columns for each of the 8 mutations and the unchanged store); its caches stay in memory. Narrow it with `--mutation` and `--task` before running it against the API.

`npm test` runs offline with no API key. It includes the end-to-end suite: real headless Chrome, the real store and Stagehand, with a scripted stand-in for the model that reads the same accessibility tree Claude would and answers from the page. Set `SKIP_BROWSER_TESTS=1` where Chrome isn't installed. `npm run typecheck` and `npm run lint` match CI.

## Layout

```
src/
  store/    catalog.ts (seed schema, pricing rule), server.ts (routes, admin API), render.ts, ui.ts (UiProfile),
            payments.ts, drift.ts (the "data changed" store)
  agent/    agent.ts (step loop, every config), heal.ts (self-heal), llm.ts (Anthropic model hook, usage meter),
            redacting-llm.ts, policy.ts (allowlist, irreversible actions, approvers), variables.ts, pricing.ts
  cache/    store.ts (cache file, per-task sessions), fingerprint.ts, extract-memo.ts
  mutations/  index.ts (the site changes, as UiProfile transforms)
  tasks/    types.ts, suite.ts (10 tasks + checkers)
  evals/    runner.ts (configs), ablation.ts, mutations.ts, metrics.ts, report.ts
  cli.ts
store/{docker,seed}/    evals/{runs (gitignored),reports}/    cache/ (gitignored)    docs/findings.md    tests/
```

Planned: `src/injections/`.

## Results

_TBD. Fill this in from `evals/reports/`._

## What I'd change

_Fill this in after shipping._
