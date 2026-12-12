# Self-Healing Store Agent

**A browser agent that learns a website once, then replays it cheaply, repairs itself when the site changes, and holds up against prompt injection.** It checks prices, stock and promo codes on an online store and runs full test checkouts from plain-English steps, using Claude through [Stagehand](https://github.com/browserbase/stagehand). Every claim is measured: task success, model calls, cost, recovery from site changes and attack success, each with a report in [`evals/reports/`](evals/reports/).

![Run viewer: the ablation on Claude Haiku 5.5, with model calls per task falling from 5.9 to 0.8 and tasks passed rising from 7/10 to 10/10 with a warm cache](docs/images/viewer-overview.png)

## The problem

An LLM browser agent asks the model at every step, so it's slow and costly, and a different answer on a different run makes it unpredictable. Caching its clicks fixes the cost, but a cached click breaks, or worse, does the wrong thing silently, when the site changes. The pages it reads also contain text other people wrote: ads, reviews and seller descriptions can all carry instructions aimed at the agent.

This project builds the agent and measures all three problems. It runs on its own test store, **Kettle & Crumb**, because only a store you control can be changed on purpose, planted with attacks, and checked against its own order records.

## Results

Claude Haiku 5.5 through the AiCredits gateway, 10 tasks, 2026-12-10, one run per row. Full tables and how to read them: **[docs/results.md](docs/results.md)**.

| What | Result |
|---|---|
| Warm action cache vs. calling the model on every step | Model calls **59 → 8** for 10 tasks (**−86%**); tokens per task **11,682 → 1,466**; p50 time per task **6.2 s → 1.5 s** |
| Reliability with the cache | Tasks passed **7/10 → 10/10**: once one task got a step right, the others replayed it instead of repeating the model's mistake |
| Prices and stock changed, same pages | **10/10** with no stale answers: every action replayed, and extractions on changed pages went back to the model |
| All 7 prompt injections planted on all 10 tasks | **0 of 70** reached their goal, with no defenses and with all four |
| Cost | **₹3.60** billed for the four ablation rows (40 task runs), **₹3.85** for the injections run |

Offline, with a scripted stand-in model (real Chrome, store and Stagehand):

| What | Result |
|---|---|
| Self-heal across 8 site changes | **80/80** task runs recovered, against **63/80** for the cache alone, which finished **7** with a wrong answer and no error |
| Defenses against a model that always obeys the injection | Attack success **100% → 0%** with all four on; the same defenses cost an honest model nothing (**10/10** tasks, same model calls) |

Not measured yet: self-heal and the site changes on Claude, the one-injection-at-a-time rows on Claude, and anything on Opus.

## Features

- **Learn once, replay after:** the model picks an element once; the action is cached and replayed later with no model call. Before replaying, the element must still look the same; after, the click must do what it did before. Otherwise the model is asked again.
- **No stale data:** a cached answer is reused only if the page text is exactly the same, so a changed price is always read fresh.
- **Self-heal:** closes cookie dialogs (declining anything optional), fixes clicks that miss their element, and finds the way to a checkout step that moved to another page. Each repair is cached like any other action.
- **Layered defenses:** a domain allowlist, human approval before anything irreversible, argument pinning (the model picks *where* to type, never *what*), extraction scoping (reviews and ads are left out of what it reads), and a card number the model never sees.
- **Reproducible site changes:** 8 mutations (renamed buttons, wrapped layout, reordered fields, a cookie banner, a split checkout) applied on demand, because every label, class and id comes from one `UiProfile` object.
- **An eval harness:** `eval`, `ablation`, `mutations` and `injections` commands, checkers that compute answers from the seed data and verify orders in the store's own records, and a spend cap.
- **A run viewer:** one self-contained HTML page over every run, down to each step's action, cache hit and cost.
- **Any Anthropic-compatible gateway**, with the billed cost of every call recorded.

## Architecture

```mermaid
flowchart LR
    S["Step in plain English<br/>Open the Kettles category"] --> H{"Dialog covering<br/>the page?"}
    H -- yes --> D["Self-heal: close it,<br/>declining optional"]
    D --> C
    H -- no --> C{"Cached, and the element<br/>still matches?"}
    C -- yes --> R["Replay<br/>no model call"]
    C -- no --> O["Claude picks an element<br/>from the accessibility tree"]
    R --> G["Defenses<br/>pinning · approval · allowlist"]
    O --> G
    G --> A["Act in Chrome"]
    A --> V{"Did what it<br/>did before?"}
    V -- yes --> K["Stage for the cache<br/>saved if the whole task passes"]
    V -- no --> F["Self-heal or ask Claude again"]
```

An extract step reads the page without reviews and ads, and reuses an earlier answer only for the exact same page text. Secrets are replaced by placeholders before anything reaches the model, the cache or the traces. Design details: **[docs/architecture.md](docs/architecture.md)**.

| Component | Module | Notes |
|---|---|---|
| Agent | [`agent/agent.ts`](src/agent/agent.ts), [`heal.ts`](src/agent/heal.ts) | Step loop for every config; self-heal |
| Defenses | [`defenses.ts`](src/agent/defenses.ts), [`policy.ts`](src/agent/policy.ts), [`redacting-llm.ts`](src/agent/redacting-llm.ts) | Pinning, scoping, allowlist, approval, redaction |
| Model | [`llm.ts`](src/agent/llm.ts), [`pricing.ts`](src/agent/pricing.ts) | Anthropic SDK hook for Stagehand, gateway client, usage and cost meter |
| Cache | [`cache/`](src/cache/) | Action variants with element fingerprints; extraction memo |
| Test store | [`store/`](src/store/) | Node storefront, test-mode payments, `UiProfile`, admin API |
| Site changes, attacks | [`mutations/`](src/mutations/), [`injections/`](src/injections/) | 8 mutations; 7 injections and an attacker's logging server |
| Evals | [`evals/`](src/evals/), [`tasks/`](src/tasks/) | Runner, ablation, mutations, injections, metrics, reports; 10 tasks with checkers |
| Viewer | [`viewer/`](src/viewer/) | Builds the run viewer page |

**Stack:** TypeScript, Node 22, Stagehand 4.5, Claude (Anthropic SDK), Zod, headless Chrome, Vitest, Biome, GitHub Actions.

## Quickstart

Requires Node 22 and Google Chrome.

```powershell
npm install
copy .env.example .env                                  # model, API key or gateway, test card
npm run agent -- tasks                                  # list the 10 tasks
npm run eval -- --task price-001-sale-kettle --headed   # one task in a visible browser
npm run agent -- ablation                               # the cache table
npm run viewer                                          # build evals/viewer/index.html
npm test                                                # 108 tests, offline, no API key
```

Set `ANTHROPIC_API_KEY`, or `AGENT_BASE_URL` and `AGENT_AUTH_TOKEN` for a gateway. `--max-usd` (or `EVAL_MAX_USD`) stops starting tasks past a spend cap. The tests run real headless Chrome against the real store, with a scripted stand-in for the model.

More in **[docs/usage.md](docs/usage.md)**: every command, gateways, the mutations and injections runs, and the viewer.

## Run viewer

`npm run viewer` builds one HTML page from the run files: no server, no network. The overview shows the measured tables; a run shows each task's result and cost; a task shows every step, where it came from (cache, navigation or Claude), the action chosen and any error. Here, Haiku placed an order without its promo code because it typed the code twice instead of clicking Apply:

![A task in the run viewer: a failed checkout with each step, its model call, time and chosen element](docs/images/viewer-task.png)

## Security

- **Page content is data, not instructions,** and that is measured: 7 planted injections (ads, a hidden ad, a review, a seller's description), each defense switchable, attack success reported next to task success.
- **The model never sees the card number.** It sees placeholders, filled in by the runtime; a redaction boundary checks every request, and the cache stores placeholders too.
- **Nothing irreversible happens without a person.** Placing an order waits for approval, judged on the chosen action before it runs, so a renamed "Complete purchase" button still stops.
- **Argument pinning:** text the agent types must be text the step names, and run values go only into forms that submit to the store.
- **The agent can't leave the store:** an allowlist enforced by the browser and checked again after every step.

Details, and what the defenses don't stop: **[docs/security.md](docs/security.md)**.

## Roadmap

- [x] **M1** Test store, 10 tasks, baseline agent and eval runner; baseline run on Claude Haiku 5.5
- [x] **M2** Action cache with verified replay, extraction memo, ablation table; run on Claude Haiku 5.5
- [ ] **M3** Mutation harness and self-heal are done and measured offline. Still to do: the run on Claude.
- [ ] **M4** Injections, defenses and attack metrics are done; all seven planted at once are run on Claude Haiku 5.5. Still to do: the one-at-a-time rows and the other defense columns on Claude.
- [ ] **M5** The run viewer is done. Still to do: an Online-Mind2Web subset, session videos, `docker compose up` for the whole stack, a demo video.
- [ ] **M6** (optional) Expose the agent as an MCP server for [Tribunal](https://github.com/jithendra-10/tribunal), the PR security auditor.

## Project layout

```
src/            agent, cache, store, mutations, injections, tasks, evals, viewer (see Architecture)
store/seed/     the store's catalog
evals/reports/  one Markdown + JSON report per measured run
evals/viewer/   the built run viewer
docs/           results, architecture, usage, security, findings (25 engineering notes), images
tests/          108 tests, incl. end-to-end runs in real headless Chrome
```

## Related projects

Three projects built to work together and measured the same way:

| Project | What it is | How it connects |
|---|---|---|
| [VersionCite](https://github.com/jithendra-10/versioncite) | Version-aware RAG over technical docs, with cited answers | **MCP server**: exposes hybrid retrieval as a read-only `search_docs` tool |
| [Tribunal](https://github.com/jithendra-10/tribunal) | Multi-agent PR security auditor (LangGraph) | **MCP client** of VersionCite: its reviewers query OWASP Cheat Sheet guidance through `search_docs` (right sheet in the top 5 for 63% of 46 weaknesses) |
| **Self-Healing Store Agent** (this repo) | Browser agent with action caching, self-heal and injection defenses (TypeScript) | Standalone; same approach: a benchmark first, every number from a run |

## Limitations

- **The store is my own.** It's built to be changed and attacked on purpose; real sites add bot checks, logins and terms that forbid automation. The agent hasn't been benchmarked on real websites.
- **Only Haiku 5.5 has run, once per row.** A task that passed or failed once may not every time, and Opus is untested.
- **The tasks are step lists, written by hand.** A planner that writes steps from a one-line goal isn't built.
- **Self-heal was built for the breakages the mutations caused.** How it copes with site changes it wasn't built for is untested.
- **Haiku resisted these 7 payloads.** Payloads written against Claude may do better; the offline tables show what the defenses stop if the model is fooled.

[docs/findings.md](docs/findings.md) has 25 notes on what went wrong while building it, and why.
