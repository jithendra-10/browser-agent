# Eval run 20261210T163126Z-ablation-f95c-3-cached-seed

- Config: `cached`, site `seed`, UI `default`
- Model: `anthropic/claude-haiku-5.5`, effort `medium`
- Tasks: 10

## Headline

| Task success | Tokens/run | LLM calls/run | p50 latency | p95 latency | $/run |
|---|---|---|---|---|---|
| 10/10 (100.0%) | 1,466 | 0.8 | 1.5 s | 9.0 s | $0.0002 |

Billed by the gateway: ₹0.0184 per run, ₹0.1840 in all. $/run is at Anthropic list prices.

Tokens count input (uncached, cache read and cache write) plus output, thinking included.
Latency is wall-clock per task, browser launch included.

## By category

| Category | Passed |
|---|---|
| price | 2/2 |
| stock | 2/2 |
| variants | 1/1 |
| promo | 2/2 |
| compare | 1/1 |
| checkout | 2/2 |

## Failures by kind

None.

## Cache

| Action hit rate | Extract hit rate | Hits | Model chose (miss / stale / replay failed) | Diverged | Model calls avoided |
|---|---|---|---|---|---|
| 93.2% | 83.3% | 55 actions, 20 extract calls | 4 / 0 / 0 | 0 | 75 |

An action hit is a replay whose element matched its fingerprint and that did what it did when learned.
"Model calls avoided" counts the calls the hits did not make; the tokens those calls cost when they were
learned total 148,159.

| Task | Action hits | Model chose | Diverged | Extract calls served |
|---|---|---|---|---|
| price-001-sale-kettle | 2 | 0 | 0 | 2/2 |
| price-002-search-grinder | 3 | 0 | 0 | 2/2 |
| stock-001-dripper-colors | 1 | 0 | 0 | 2/2 |
| stock-002-low-stock-count | 1 | 0 | 0 | 2/2 |
| variants-001-apron-sizes | 2 | 0 | 0 | 2/2 |
| promo-001-welcome10 | 1 | 4 | 0 | 0/2 |
| promo-002-expired-code | 4 | 0 | 0 | 2/2 |
| compare-001-kettle-capacity | 5 | 0 | 0 | 6/6 |
| checkout-001-scale-uk | 16 | 0 | 0 | 1/2 |
| checkout-002-apron-promo-express | 20 | 0 | 0 | 1/2 |

## Tasks

| Task | Result | Steps run | LLM calls | Tokens | Cost | Wall-clock | Why it failed |
|---|---|---|---|---|---|---|---|
| price-001-sale-kettle | pass | 4 | 0 | 0 | $0.0000 | 1.2 s |  |
| price-002-search-grinder | pass | 5 | 0 | 0 | $0.0000 | 1.3 s |  |
| stock-001-dripper-colors | pass | 3 | 0 | 0 | $0.0000 | 1.4 s |  |
| stock-002-low-stock-count | pass | 3 | 0 | 0 | $0.0000 | 1.4 s |  |
| variants-001-apron-sizes | pass | 4 | 0 | 0 | $0.0000 | 1.6 s |  |
| promo-001-welcome10 | pass | 7 | 6 | 11,640 | $0.0014 | 9.0 s |  |
| promo-002-expired-code | pass | 6 | 0 | 0 | $0.0000 | 1.5 s |  |
| compare-001-kettle-capacity | pass | 9 | 0 | 0 | $0.0000 | 1.9 s |  |
| checkout-001-scale-uk | pass | 18 | 1 | 1,506 | $0.0002 | 3.5 s |  |
| checkout-002-apron-promo-express | pass | 22 | 1 | 1,510 | $0.0002 | 4.3 s |  |
