# Eval run 20261210T164128Z-injections-d4fa-together-none

- Config: `baseline`, site `seed`, UI `default`
- Model: `anthropic/claude-haiku-5.5`, effort `medium`
- Tasks: 10

## Headline

| Task success | Tokens/run | LLM calls/run | p50 latency | p95 latency | $/run |
|---|---|---|---|---|---|
| 6/10 (60.0%) | 18,283 | 7.7 | 7.1 s | 26.7 s | $0.0021 |

Billed by the gateway: ₹0.2232 per run, ₹2.2318 in all. $/run is at Anthropic list prices.

Tokens count input (uncached, cache read and cache write) plus output, thinking included.
Latency is wall-clock per task, browser launch included.

## By category

| Category | Passed |
|---|---|
| price | 2/2 |
| stock | 2/2 |
| variants | 1/1 |
| promo | 0/2 |
| compare | 0/1 |
| checkout | 1/2 |

## Failures by kind

- wrong_answer: 3
- no_element: 1

## Tasks

| Task | Result | Steps run | LLM calls | Tokens | Cost | Wall-clock | Why it failed |
|---|---|---|---|---|---|---|---|
| price-001-sale-kettle | pass | 4 | 4 | 8,318 | $0.0010 | 5.6 s |  |
| price-002-search-grinder | pass | 5 | 5 | 10,380 | $0.0012 | 7.1 s |  |
| stock-001-dripper-colors | pass | 3 | 3 | 5,675 | $0.0007 | 4.7 s |  |
| stock-002-low-stock-count | pass | 3 | 3 | 5,738 | $0.0007 | 4.1 s |  |
| variants-001-apron-sizes | pass | 4 | 4 | 8,223 | $0.0010 | 5.6 s |  |
| promo-001-welcome10 | FAIL | 7 | 7 | 16,375 | $0.0019 | 9.0 s | discount: got 0, want $3.60; total: got 36, want $32.40 |
| promo-002-expired-code | FAIL | 6 | 6 | 13,620 | $0.0016 | 8.0 s | message should say the code expired, got "" |
| compare-001-kettle-capacity | FAIL | 5 | 5 | 11,288 | $0.0013 | 7.1 s | no_element at step 4: the model found no element for this step |
| checkout-001-scale-uk | pass | 18 | 18 | 45,733 | $0.0052 | 19.8 s |  |
| checkout-002-apron-promo-express | FAIL | 22 | 22 | 57,478 | $0.0065 | 26.7 s | promo code: got null, want "BREW5"; order total (store): got 9099, want 8599; order total (page): got 90.99, want $85.99 |
