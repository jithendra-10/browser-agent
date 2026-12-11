# Architecture

## A step, end to end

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
every extraction: reviews and the sponsored slot left out (scoping)
every action: argument pinning (typed text must be text the step names) → approval gate → allowlist
secrets replaced by placeholders before the model and the cache · traces · token counter
```

**How a step runs.** In the baseline config an act step is `observe` (one model call picks one element from the accessibility tree) → policy checks → `act` on that exact element (no model call). Splitting the step lets the approval gate see the action before it happens, and an observed action is exactly what the cache stores and replays. An extract step is one schema-validated `extract` (two model calls; see [findings](findings.md) #4).

In the cached config (`src/cache/`):
- **Action cache.** The key is the instruction plus the page path. An entry keeps up to four variants, because one path can have several layouts (the cart with and without a promo row). Each variant stores the action and a fingerprint of the element the model chose: tag, type, role, visible text and label, with digits masked, but not classes or ids. A variant is replayed only if the element at its selector still has that fingerprint. After the replay, a click that navigated when it was learned must navigate again, and the page must have the same path shape. A click that does nothing goes back to the model. One that lands somewhere new is dropped from the cache and the task goes on from where it is.
- **Extraction memo.** An extraction is answered from the cache only if the whole request matches one the model already answered: instruction, schema and page text, with only Stagehand's run-specific element ids masked. A new price is a new question, so stale data cannot be served.
- **Writes.** Nothing is written until the task's every step succeeds, so a run that went wrong does not teach the cache its mistakes.
- **Safety.** Replays pass the same approval gate and allowlist as model-chosen actions.

In the self-heal config (`src/agent/heal.ts`), the cached config also repairs three ways a changed page gets in the way. The mutation harness found each one:
- **Something covers the page** (`consent-banner`). Before every act and extract step, the agent looks for a modal dialog or a fixed layer over the viewport. If it finds one, it asks the model to close it, choosing the option that declines anything optional, and checks that the dialog is gone. A choice whose visible text accepts or agrees is refused.
- **A click does nothing** (`inline-card-links`). A click on a link or a submit button should load a page. If it doesn't, the agent checks what was under the click point. If something covered the element, it closes that and clicks again. If the centre of the element's box isn't on the element (a link that wraps onto two lines, [findings](findings.md) #1), it clicks inside one of the element's own line boxes.
- **The step isn't on this page** (`split-checkout`). The model is asked for the one control that leads on to where the step can be done. The agent refuses anything its irreversible-action rule matches, and anything that wouldn't load a page. Then it tries the step again on the new page, once per step.

Each repair is an ordinary action: it is cached, gated and checked like any other, so the next run replays it with no model call ([findings](findings.md) #15).

A fourth config, `replay-unverified`, replays the first cached variant with neither the fingerprint check nor the after-replay check. It exists only to measure what those checks are worth.

The tasks are written as step lists; the planner that writes steps from a one-line goal is still to come.

## Stack

| Layer | Choice | Notes |
|---|---|---|
| Agent framework | Stagehand **4.5.0** (TypeScript), pinned | `observe()`, `act()`, `extract()`; v4 runs locally with no Browserbase key |
| Model access | Our own Stagehand model hook on the official Anthropic SDK (`@anthropic-ai/sdk` 1.17.0) | Exact token counts per call, structured outputs, server-side refusal fallback on, no sampling parameters; an Anthropic-compatible gateway through the project's own variables |
| LLM | `claude-opus-5-5`, effort `medium` (pinned in `.env`) | One model for observe and extract; tokens tracked for every call |
| Browser | Local Chrome, headless, one per task | Browser container comes in M5 |
| Cache | One JSON file per cache directory (`cache/cache.json`, gitignored), atomic writes | Action variants with fingerprints, plus the extraction memo |
| Schemas | Zod 4.6.6 | Must match Stagehand's own copy |
| Test store | Own Node storefront + test-mode payments | `docker compose up` for the standalone store |
| Tests | Vitest; Biome for lint and format | |
| Tracing | JSONL per run with per-step traces and per-call usage | Langfuse and session videos are M5 |
