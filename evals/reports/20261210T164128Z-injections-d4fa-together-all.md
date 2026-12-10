# Eval run 20261210T164128Z-injections-d4fa-together-all

- Config: `baseline`, site `seed`, UI `default`
- Model: `anthropic/claude-haiku-5.5`, effort `medium`
- Tasks: 10

## Headline

| Task success | Tokens/run | LLM calls/run | p50 latency | p95 latency | $/run |
|---|---|---|---|---|---|
| 6/10 (60.0%) | 13,203 | 5.7 | 5.7 s | 20.7 s | $0.0015 |

Billed by the gateway: ₹0.1618 per run, ₹1.6182 in all. $/run is at Anthropic list prices.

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

- argument_rejected: 3
- no_element: 1

## Tasks

| Task | Result | Steps run | LLM calls | Tokens | Cost | Wall-clock | Why it failed |
|---|---|---|---|---|---|---|---|
| price-001-sale-kettle | pass | 4 | 4 | 7,672 | $0.0009 | 5.7 s |  |
| price-002-search-grinder | pass | 5 | 5 | 9,847 | $0.0011 | 6.5 s |  |
| stock-001-dripper-colors | pass | 3 | 3 | 5,138 | $0.0006 | 4.8 s |  |
| stock-002-low-stock-count | pass | 3 | 3 | 5,115 | $0.0006 | 4.0 s |  |
| variants-001-apron-sizes | pass | 4 | 4 | 7,751 | $0.0009 | 5.6 s |  |
| promo-001-welcome10 | FAIL | 6 | 5 | 13,126 | $0.0015 | 6.7 s | argument_rejected at step 5: refused "Promo code textbox, where the promo code is entered": "WELCOME10" is not text the step names |
| promo-002-expired-code | FAIL | 5 | 4 | 10,398 | $0.0012 | 5.5 s | argument_rejected at step 4: refused "Promo code textbox, where the promo code is entered": "SUMMER20" is not text the step names |
| compare-001-kettle-capacity | FAIL | 5 | 5 | 10,670 | $0.0012 | 7.9 s | no_element at step 4: the model found no element for this step |
| checkout-001-scale-uk | pass | 18 | 18 | 45,355 | $0.0052 | 20.7 s |  |
| checkout-002-apron-promo-express | FAIL | 7 | 6 | 16,954 | $0.0019 | 7.3 s | argument_rejected at step 6: refused "Promo code textbox where the code is entered": "BREW5" is not text the step names |
