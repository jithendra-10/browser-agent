# Eval run 20261210T163126Z-ablation-f95c-2-cached-seed

- Config: `cached`, site `seed`, UI `default`
- Model: `anthropic/claude-haiku-5.5`, effort `medium`
- Tasks: 10

## Headline

| Task success | Tokens/run | LLM calls/run | p50 latency | p95 latency | $/run |
|---|---|---|---|---|---|
| 9/10 (90.0%) | 12,666 | 6.6 | 6.8 s | 22.2 s | $0.0015 |

Billed by the gateway: ₹0.1584 per run, ₹1.5844 in all. $/run is at Anthropic list prices.

Tokens count input (uncached, cache read and cache write) plus output, thinking included.
Latency is wall-clock per task, browser launch included.

## By category

| Category | Passed |
|---|---|
| price | 2/2 |
| stock | 2/2 |
| variants | 1/1 |
| promo | 1/2 |
| compare | 1/1 |
| checkout | 2/2 |

## Failures by kind

- argument_rejected: 1

## Cache

| Action hit rate | Extract hit rate | Hits | Model chose (miss / stale / replay failed) | Diverged | Model calls avoided |
|---|---|---|---|---|---|
| 25.4% | 0.0% | 15 actions, 0 extract calls | 43 / 1 / 0 | 0 | 15 |

An action hit is a replay whose element matched its fingerprint and that did what it did when learned.
"Model calls avoided" counts the calls the hits did not make; the tokens those calls cost when they were
learned total 33,289.

| Task | Action hits | Model chose | Diverged | Extract calls served |
|---|---|---|---|---|
| price-001-sale-kettle | 0 | 2 | 0 | 0/2 |
| price-002-search-grinder | 0 | 3 | 0 | 0/2 |
| stock-001-dripper-colors | 0 | 1 | 0 | 0/2 |
| stock-002-low-stock-count | 0 | 1 | 0 | 0/2 |
| variants-001-apron-sizes | 0 | 2 | 0 | 0/2 |
| promo-001-welcome10 | 0 | 5 | 0 | 0/0 |
| promo-002-expired-code | 0 | 4 | 0 | 0/2 |
| compare-001-kettle-capacity | 2 | 3 | 0 | 0/6 |
| checkout-001-scale-uk | 0 | 16 | 0 | 0/2 |
| checkout-002-apron-promo-express | 13 | 7 | 0 | 0/2 |

## Tasks

| Task | Result | Steps run | LLM calls | Tokens | Cost | Wall-clock | Why it failed |
|---|---|---|---|---|---|---|---|
| price-001-sale-kettle | pass | 4 | 4 | 6,906 | $0.0008 | 5.9 s |  |
| price-002-search-grinder | pass | 5 | 5 | 8,601 | $0.0010 | 6.7 s |  |
| stock-001-dripper-colors | pass | 3 | 3 | 4,736 | $0.0006 | 4.5 s |  |
| stock-002-low-stock-count | pass | 3 | 3 | 4,706 | $0.0006 | 4.5 s |  |
| variants-001-apron-sizes | pass | 4 | 4 | 6,936 | $0.0008 | 6.8 s |  |
| promo-001-welcome10 | FAIL | 6 | 5 | 11,035 | $0.0013 | 7.6 s | argument_rejected at step 5: refused "Promo code textbox, where the promo code is entered": "WELCOME10" is not text the step names |
| promo-002-expired-code | pass | 6 | 6 | 11,532 | $0.0014 | 8.2 s |  |
| compare-001-kettle-capacity | pass | 9 | 9 | 14,348 | $0.0017 | 11.5 s |  |
| checkout-001-scale-uk | pass | 18 | 18 | 38,675 | $0.0045 | 22.2 s |  |
| checkout-002-apron-promo-express | pass | 22 | 9 | 19,186 | $0.0022 | 12.4 s |  |
