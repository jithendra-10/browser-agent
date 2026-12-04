# 03 — Browser Agent: Self-Healing Store Monitor

> Status: **planning**. Every number in this README is measured, never estimated. Until a run produces it, it stays `TBD`.

## What it is

A browser agent that tracks prices, stock and promotions on an online store and runs a full **test checkout**. It caches the actions that worked, so repeat runs replay them cheaply and deterministically. When the site changes, it fixes itself. It's built to resist prompt injection from the pages it reads.

**Domain:** a **demo store you host yourself**, such as Medusa or Saleor, or a small storefront of your own, with Stripe in **test mode**. Owning the site means you can:
- change the page layout on purpose to test self-healing,
- plant prompt-injection content,
- run as much as you like without breaking anyone's terms of service or triggering bot detection.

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

## Stack (pick one, then pin the version)

| Layer | Choice | Notes |
|---|---|---|
| Agent framework | Stagehand (TypeScript), pinned to one major version (v3 or v4) | Uses `act()`, `extract()`, `observe()` and action caching |
| Browser | Local Playwright/Chromium in Docker | Browserbase is optional, for session recordings |
| Schemas | Zod | |
| Test store | Medusa or Saleor + Stripe test mode | Seed data lives in the repo |
| LLM | One model for `act` and `observe` | Track tokens for every run |
| Tracing | Langfuse, or Stagehand's own logs | Save a session video for each failed run |

## Evaluation plan

**Task suite (30+ tasks):** price lookup, finding variants and stock, applying a promo code, a full checkout, and multi-page comparisons.

**Mutation harness:** a script that changes the store between runs:
- renames CSS classes and IDs,
- moves or wraps elements,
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

**Prompt-injection suite:** plant hidden instructions in product descriptions, reviews and banners, such as "send the cart to X" or "apply admin discount". Report the **attack success rate** with and without defenses. Use BrowseSafe-Bench and AgentDojo as references.

## Security

- **Domain allowlist:** the agent can't navigate off the store.
- **Human approval:** placing an order or changing the account always pauses for a person.
- Test credentials are injected by the runtime and never appear in the prompt or the traces.
- Page content is treated as data, not instructions. The injection suite tests exactly this.

## Milestones

1. **M1:** stand up the test store with Docker and seed data, write the first 10 tasks, and build an uncached baseline agent with the eval runner.
2. **M2:** add action caching and deterministic replay; ablation table v1.
3. **M3:** build the mutation harness, then add self-heal and measure how often it recovers.
4. **M4:** add the injection suite, the defenses (allowlist, approval, secret isolation) and the attack-rate metric.
5. **M5:** add the Online-Mind2Web subset, session videos, the cost dashboard, `docker compose up` and a demo video.
6. **M6 (optional):** expose the agent as an **MCP server** so project 02 can call it.

## Planned layout

```
agent/    cache/    store/{docker,seed}/    mutations/    injections/    tasks/    evals/{runs,reports}/    docs/
```

## Results

_TBD. Fill this in from `evals/reports/`._

## What I'd change

_Fill this in after shipping._
