# Findings

Things learned while building, each with how it was found and what was done. Stagehand version: 4.5.0.

## 1. A wrapped link can't be clicked

**Seen:** in the first offline run, three tasks clicked a product link and stayed on the category page.

**Cause:** Stagehand clicks the centre of the element's bounding box. A product name that wraps onto two lines makes a link whose box spans both lines, and its centre falls in the gap between them. `document.elementFromPoint` at that point returns the parent `<h2>`, so the click lands on the heading and nothing happens. `act()` still reports success.

**Done:** the store's card titles are block-level links, as most real storefronts make them. The wrapped inline link goes into the M3 mutation set: it's a realistic layout change that breaks a "successful" click silently, which is exactly what self-heal has to catch.

## 2. `act()` returns before the page it opens has loaded

**Seen:** after the fix above, an extract step right after a click sometimes read the page being left.

**Cause:** `act()` resolves once the click is dispatched, not once the navigation it triggers finishes.

**Done:** before any click or key press, the agent marks the current document (`window.__agentDocMark`). Afterwards it waits up to 1 s for the mark to disappear, which means a new document replaced it, then waits for that document's `load` event. A click that does not navigate (a radio button) costs the full 1 s. The model never sees the mark.

## 3. Stagehand's variables keep a card number out of the prompt only until the field is filled

**Seen:** the end-to-end test checks every request the model receives for the test card values. It failed: the card number, expiry and CVC each appeared.

**Cause:** `%cardNumber%` keeps the value out of the instruction, but once the field is filled, the next step's accessibility tree contains it (`textbox: Card number` → `StaticText: 4242…`).

**Done:** every model request goes through `withRedaction` (`src/agent/redacting-llm.ts`), which replaces each secret value with its placeholder before the request reaches whichever model is configured. Matching is by whole token, so a CVC of `123` does not corrupt element ids like `[0-123]` or prices like `$123.00`. The e2e test now asserts both that no secret reaches the model and that the placeholder did (so the page really showed the value). Limitation: screenshots are not scrubbed, so the agent sends none.

## 4. An extract step costs two model calls

Each `extract()` makes an `Extraction` call and then a `Metadata` call ("progress", "completed"). Token accounting counts both; a task's call count is 1 per act step plus 2 per extract step, and the e2e test asserts exactly that.

## 5. Smaller integration notes

- `browser.context.setDomainPolicy()` throws until `Stagehand.create({ browser })` has attached the context, so the allowlist is set after creation. A blocked navigation lands on `chrome-error://chromewebdata/`, which the agent's own URL check also rejects.
- Stagehand 4.5.0 depends on zod 4.6.6, although its README says `zod@~4.4.3`. Extraction schemas must come from the same zod copy or they fail to typecheck, so zod is pinned to 4.6.6.
- Stagehand 4.5.0 declares Node >= 22.18. Everything here, the e2e suite included, also runs on 22.11; npm prints an engine warning.
- With a custom model, nothing in Stagehand's request needs a Browserbase key for local runs.
