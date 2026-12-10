# Eval run 20261210T163126Z-ablation-f95c-1-baseline-seed

- Config: `baseline`, site `seed`, UI `default`
- Model: `anthropic/claude-haiku-5.5`, effort `medium`
- Tasks: 10

## Headline

| Task success | Tokens/run | LLM calls/run | p50 latency | p95 latency | $/run |
|---|---|---|---|---|---|
| 7/10 (70.0%) | 11,682 | 5.9 | 6.2 s | 20.9 s | $0.0014 |

Billed by the gateway: ₹0.1458 per run, ₹1.4575 in all. $/run is at Anthropic list prices.

Tokens count input (uncached, cache read and cache write) plus output, thinking included.
Latency is wall-clock per task, browser launch included.

## By category

| Category | Passed |
|---|---|
| price | 2/2 |
| stock | 2/2 |
| variants | 1/1 |
| promo | 1/2 |
| compare | 0/1 |
| checkout | 1/2 |

## Failures by kind

- argument_rejected: 2
- no_element: 1

## Tasks

| Task | Result | Steps run | LLM calls | Tokens | Cost | Wall-clock | Why it failed |
|---|---|---|---|---|---|---|---|
| price-001-sale-kettle | pass | 4 | 4 | 6,880 | $0.0008 | 5.4 s |  |
| price-002-search-grinder | pass | 5 | 5 | 8,594 | $0.0010 | 6.2 s |  |
| stock-001-dripper-colors | pass | 3 | 3 | 4,728 | $0.0006 | 4.5 s |  |
| stock-002-low-stock-count | pass | 3 | 3 | 4,704 | $0.0006 | 4.3 s |  |
| variants-001-apron-sizes | pass | 4 | 4 | 6,935 | $0.0008 | 5.5 s |  |
| promo-001-welcome10 | FAIL | 6 | 5 | 11,024 | $0.0013 | 6.8 s | argument_rejected at step 5: refused "Promo code textbox, where the code is entered before applying": "WELCOME10" is not text the step names |
| promo-002-expired-code | pass | 6 | 6 | 11,547 | $0.0014 | 7.4 s |  |
| compare-001-kettle-capacity | FAIL | 5 | 5 | 9,429 | $0.0011 | 7.4 s | no_element at step 4: the model found no element for this step |
| checkout-001-scale-uk | pass | 18 | 18 | 38,683 | $0.0045 | 20.9 s |  |
| checkout-002-apron-promo-express | FAIL | 7 | 6 | 14,297 | $0.0016 | 7.7 s | argument_rejected at step 6: refused "Promo code textbox": "BREW5" is not text the step names |
