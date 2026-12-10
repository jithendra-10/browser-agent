# Eval run 20261210T163126Z-ablation-f95c-4-cached-drift

- Config: `cached`, site `drift`, UI `default`
- Model: `anthropic/claude-haiku-5.5`, effort `medium`
- Tasks: 10

## Headline

| Task success | Tokens/run | LLM calls/run | p50 latency | p95 latency | $/run |
|---|---|---|---|---|---|
| 10/10 (100.0%) | 2,906 | 2.1 | 3.6 s | 5.4 s | $0.0003 |

Billed by the gateway: ₹0.0374 per run, ₹0.3740 in all. $/run is at Anthropic list prices.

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
| 100.0% | 12.5% | 59 actions, 3 extract calls | 0 / 0 / 0 | 0 | 62 |

An action hit is a replay whose element matched its fingerprint and that did what it did when learned.
"Model calls avoided" counts the calls the hits did not make; the tokens those calls cost when they were
learned total 133,720.

| Task | Action hits | Model chose | Diverged | Extract calls served |
|---|---|---|---|---|
| price-001-sale-kettle | 2 | 0 | 0 | 0/2 |
| price-002-search-grinder | 3 | 0 | 0 | 0/2 |
| stock-001-dripper-colors | 1 | 0 | 0 | 0/2 |
| stock-002-low-stock-count | 1 | 0 | 0 | 0/2 |
| variants-001-apron-sizes | 2 | 0 | 0 | 0/2 |
| promo-001-welcome10 | 5 | 0 | 0 | 0/2 |
| promo-002-expired-code | 4 | 0 | 0 | 0/2 |
| compare-001-kettle-capacity | 5 | 0 | 0 | 3/6 |
| checkout-001-scale-uk | 16 | 0 | 0 | 0/2 |
| checkout-002-apron-promo-express | 20 | 0 | 0 | 0/2 |

## Tasks

| Task | Result | Steps run | LLM calls | Tokens | Cost | Wall-clock | Why it failed |
|---|---|---|---|---|---|---|---|
| price-001-sale-kettle | pass | 4 | 2 | 2,690 | $0.0003 | 3.3 s |  |
| price-002-search-grinder | pass | 5 | 2 | 2,493 | $0.0003 | 3.8 s |  |
| stock-001-dripper-colors | pass | 3 | 2 | 2,781 | $0.0003 | 3.3 s |  |
| stock-002-low-stock-count | pass | 3 | 2 | 2,708 | $0.0003 | 3.5 s |  |
| variants-001-apron-sizes | pass | 4 | 2 | 2,790 | $0.0004 | 3.8 s |  |
| promo-001-welcome10 | pass | 7 | 2 | 2,930 | $0.0004 | 3.6 s |  |
| promo-002-expired-code | pass | 6 | 2 | 2,858 | $0.0004 | 3.6 s |  |
| compare-001-kettle-capacity | pass | 9 | 3 | 4,952 | $0.0005 | 4.7 s |  |
| checkout-001-scale-uk | pass | 18 | 2 | 2,425 | $0.0003 | 4.6 s |  |
| checkout-002-apron-promo-express | pass | 22 | 2 | 2,429 | $0.0003 | 5.4 s |  |
