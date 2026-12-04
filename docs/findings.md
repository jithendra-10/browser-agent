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

## 5. Stagehand's selectors are absolute positional XPaths

**Seen:** every observed action's selector looks like `xpath=/html[1]/body[1]/main[1]/form[1]/fieldset[2]/input[3]`. None uses an id or a class.

**What it means for the cache:**
- Renaming classes or ids does not break a cached action. The cache e2e test renames every class and id in the store's `UiProfile`, and every action still replays.
- Moving or wrapping an element shifts the path. The selector then points at a different element, or at nothing.
- So a selector alone can't be trusted. Before a replay, the cache compares the element now at the path with a fingerprint of the element the model chose: tag, type, role, visible text and label, with digits masked.

## 6. One page path, several layouts

**Seen:** in the first cold run, the second checkout task found a cache entry for "Go to checkout from the cart" on `/cart`, but its element didn't match. The first checkout learned the step on a cart with no promo code. The second has a promo row above the button, which moves it down one position.

**Done:** an entry keeps up to four variants, and the first one whose element matches is replayed. That cold run ended with 42 cached steps and 43 variants.

## 7. A renamed button keeps its XPath

**Seen:** the fallback test renames "Add to cart" to "Add to bag". The model chose the same element under its new name, so the new variant had the same selector as the old one, and the cache overwrote the old variant instead of keeping both. Switching back to the old name would have needed the model again.

**Done:** a variant's identity is its selector plus its fingerprint. Both names now replay; the test checks both.

## 8. Extraction answers are cached by page content

**Why:** a monitor exists to notice changes, so a cached answer must never hide one. The memo key is the whole request: instruction, schema, and the page's accessibility tree. Only Stagehand's element ids are masked, because they follow Chrome's node numbering and differ from run to run.

**Seen (offline ablation):**
- On the unchanged store, 22 of 24 extract calls were served from the cache. The two misses were order confirmations, which carry a new order id and email every run.
- On the store with changed prices and stock, all 12 extract steps went back to the model, and every checker (which expects the new data) passed.
- The 3 calls served on that run were `Metadata` calls. Those requests contain only the extracted values, and the kettle capacities had not changed.

## 9. What a replay is checked for

**Before the replay:** the element must match the fingerprint.

**After the replay:**
- A click that navigated when it was learned must navigate again. If it doesn't, nothing happened (the wrapped-link case in #1 fails this way). The variant is dropped, and the model is asked again.
- The new page must have the same path shape (digits masked, so order ids don't count). If it doesn't, the variant is dropped and the task goes on from where it is. Repeating an action that already did something is not safe in general.
- The e2e test forces both cases by editing what the cache remembers.

## 10. Smaller integration notes

- `browser.context.setDomainPolicy()` throws until `Stagehand.create({ browser })` has attached the context, so the allowlist is set after creation. A blocked navigation lands on `chrome-error://chromewebdata/`, which the agent's own URL check also rejects.
- Stagehand 4.5.0 depends on zod 4.6.6, although its README says `zod@~4.4.3`. Extraction schemas must come from the same zod copy or they fail to typecheck, so zod is pinned to 4.6.6.
- Stagehand 4.5.0 declares Node >= 22.18. Everything here, the e2e suite included, also runs on 22.11; npm prints an engine warning.
- With a custom model, nothing in Stagehand's request needs a Browserbase key for local runs.
- Stagehand sometimes logs `CDP response failed ... Cannot find context with specified id`. It comes from the agent's navigation probe (#2) evaluating in a document that is being replaced. The probe catches it, and the step goes on. It appears in baseline-only runs too, so the cache did not cause it.

## 11. A mutation must change only what it says it changes

**Seen:** the first `rename-ids-classes` run failed `price-001` and `compare-001`, which the mutation shouldn't touch.

**Cause:** the store's stylesheet named the default classes directly. Renamed elements lost their styles, the product grid fell back to plain block layout, and the product names wrapped differently. That is #1 again, caused by the harness itself.

**Done:** the stylesheet is rewritten with the same class map as the markup (`styleFor` in `src/store/render.ts`), so a renamed class keeps its style. Now the mutation renames classes and ids and changes nothing else; under every config it passes all 10 tasks.

## 12. The wrapped-link mutation needs names that wrap onto exactly two lines

**Seen:** the first `inline-card-links` attempt made product links inline, but every click still worked.

**Cause:** the names wrapped onto three lines. A box that spans three lines has its centre on the middle line, which is link text. Only two lines put the centre in the gap (#1).

**Done:** a probe measured every product name at several card widths. At 240px, every product name in all four categories and on the search page wraps onto exactly two lines, and every centre lands on the `<h2>` (re-checked 2026-12-04). That is the mutation's width.

## 13. A dialog hides the page from the click, not from the model

**Expected:** the `consent-banner` mutation's own description (written before it was measured) says content behind a modal dialog may be missing from the accessibility tree.

**Seen:** it isn't. The tree Stagehand sends shows the page and the dialog together, so the model picks the right element. The click lands on the dialog instead, nothing happens, and `act()` reports success. The baseline then reads the wrong page: `price-001` reported the home page's $49 kettle as the sale kettle's price. Or it stops a few steps later with `no_element`.

**Done:** self-heal looks for a covering dialog before every act and extract step, not after a click fails. It also runs a hit test when a click that should navigate doesn't, and if something covers the element, closes it and clicks again.

## 14. Replaying without the fingerprint check ships the order to the wrong address

**Seen:** `reorder-fields` swaps the street and city fields and puts the CVC before the expiry. With the fingerprint check off (`replay-unverified`), the replay typed the CVC into the expiry field. The store rejected the date, and the run stopped at "Place the order" with `no_element`. That failure is loud, and it hid the address swap.

**Done:** `reorder-address-fields` was added after that measurement. It is the address swap alone, with payment unchanged. Unchecked, the replay typed the street into the city field and the city into the street field. The store accepted both, and the order was placed with no error. Only the checker caught it, after it learned to compare the order's name and address with the values the agent was given (`CheckContext.values`). The fingerprint check sends those steps back to the model (`stale`), and the order is right.

## 15. How self-heal repairs, and what it refuses

- **Every repair is an ordinary action.** Closing a dialog and following a new flow step go through the same path as any step: cache lookup, model choice, approval gate, allowlist, staging. What a repair learned is cached, so the next run replays it with no model call.
  - A dismissal is cached under its own instruction and page.
  - A bridge is cached as a variant of the step it was for, marked `bridge`. It is tried only after the step's own variants, so it is used only where the step isn't on the page.
  - A click that needed to land inside the element's box is cached with `click: "own-box"`.
- **A dismissal must decline.** The model is asked for the option that declines anything optional. The agent refuses a choice whose visible text accepts, agrees, allows all, subscribes or signs up. It judges the control's own text, not the model's description of it: a description like "declines optional cookies, accepts only necessary ones" contains "accepts".
- **A bridge must be reversible and must load a page.** The step's instruction goes to the model with a request for the one control that leads on, and with an explicit ban on anything that places an order, pays, deletes or signs up. Whatever the model says, the agent's own irreversible-action rule is checked before the click. A refused bridge never reaches the approval gate, so it can't be approved by accident. The e2e test makes the model choose "Place order" and checks that the bridge was refused without the approval gate ever being asked. A step gets one bridge, learned or replayed from the cache, so cached bridges cannot chain or loop.
- **A repaired replay is still a hit.** When a replayed click lands in the gap of a wrapped link, the agent retries inside the box. If that works, no model call was made, and the variant is updated in place.
