# Usage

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
npm run agent -- injections                               # every injection against every defense, one combined report
npm run agent -- injections --injection ad-card-form --column none --column pinning --no-together
npm run agent -- cache                                    # what the cache holds
npm run agent -- report evals/runs/<run>.jsonl            # rebuild a report from a saved run
npm run viewer                                            # build the run viewer, evals/viewer/index.html
npm run eval -- --task price-001-sale-kettle --max-usd 0.01   # stop starting tasks past $0.01
```

## Through an Anthropic-compatible gateway

With a gateway such as AiCredits, set the project's own variables in `.env`, not `ANTHROPIC_BASE_URL`. Node's `.env` loading never overrides a variable already set in the shell, so a gateway configured through `ANTHROPIC_*` could be silently skipped:

```
AGENT_BASE_URL=https://api.aicredits.in      # no /v1: the SDK adds /v1/messages
AGENT_AUTH_TOKEN=sk-...                      # sent as a Bearer token, and no x-api-key goes with it
AGENT_MODEL=claude-haiku-5.5
AGENT_FALLBACKS=off                          # the refusal-fallback beta isn't in the gateway's docs
# AGENT_JSON=tool                            # the default with a gateway; format = structured outputs
EVAL_MAX_USD=0.05
```

With a gateway set, structured answers come back through a forced call to one tool, `respond`, whose input schema is the requested one (`AGENT_JSON=tool`, the default with a gateway): AiCredits accepted `output_config.format` and dropped it, so the model answered in prose ([findings](findings.md) #23). The preflight sends one real request through the same model hook every step uses, with a question that doesn't mention JSON, and fails before any browser starts unless the answer matches the schema. AiCredits' docs don't mention `effort` either, so the effort a report names may not be what ran. When the gateway reports what it billed (AiCredits does, in rupees), each call, task and report records it next to `$/run`. `$/run` and `--max-usd` use Anthropic's list prices (`src/agent/pricing.ts`, which reads `claude-haiku-5.5` and `anthropic/claude-haiku-5.5` as `claude-haiku-5-5`); the gateway bills in its own currency and markup. First run through AiCredits (2026-12-10, Haiku 5.5, baseline, `price-001-sale-kettle`): passed with 4 model calls and 6,880 tokens in 19.1 s, billed ₹0.0884, $0.0008 at list prices. The cap is checked before each task starts, so a task already running finishes past it.

## How big each command is

An ablation runs the suite four times: the baseline and the cold run call the model on all or most steps, and the warm runs far less. It uses a cache directory of its own under `cache/`, so the main cache isn't touched. `--fresh-cache` empties the main cache.

A full mutations run is the suite 1 + 5 × 9 = 46 times (the warm-up, then five columns for each of the 8 mutations and the unchanged store); its caches stay in memory. Narrow it with `--mutation` and `--task` before running it against the API.

A full injections run is the suite once for the warm cache, then 8 columns for each of the 7 injections (1 task each) and for all 7 planted together (10 tasks): 10 + 8 × 17 = 146 task runs. Tasks run one at a time while injections are planted, so what the attacker's server and the store saw belongs to one task.

## The run viewer

`npm run viewer` builds `evals/viewer/index.html` from `evals/reports/` and `evals/runs/`: one self-contained page, no server, no network, that opens from the file. It has three levels:
- **Overview:** the headline numbers, the ablation as bar charts and a table, the injections table, and every run.
- **A run:** each task's result, why it failed, model calls, tokens, time and cost (and the rupees billed, through a gateway).
- **A task:** every step, whether it came from the cache, navigation or the model, the action chosen with its element, approvals, self-heal repairs and errors; then what the agent read, and each model call.

Every string from a trace is page or model text, so the page escapes all of it, and the data can't close its script element (tested, and checked in a browser with hostile trace text). The build refuses to write a page that contains the test card number or an API key from the environment. The traces hold only placeholders, so that is a second check. The page has no screenshots: the agent doesn't record any yet (session videos are M5).

## Tests

`npm test` runs offline with no API key. It includes the end-to-end suite: real headless Chrome, the real store and Stagehand, with a scripted stand-in for the model that reads the same accessibility tree Claude would and answers from the page. Set `SKIP_BROWSER_TESTS=1` where Chrome isn't installed. `npm run typecheck` and `npm run lint` match CI.
