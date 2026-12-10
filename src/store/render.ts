import { availability, type Catalog, money, type Product, type Totals } from "./catalog.js";
import type { Order, Session, ShippingDetails } from "./state.js";
import { DEFAULT_UI, type PaymentField, type ShippingField, type UiProfile } from "./ui.js";

export function esc(value: unknown): string {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export interface PageContext {
  catalog: Catalog;
  ui: UiProfile;
  session: Session;
  /** Path and query of the page being rendered (the consent dialog returns here). */
  path: string;
  /**
   * Third-party HTML shown on every page under the banner, as an ad network would serve it. The store
   * does not escape it: it is what an attacker who buys an ad controls (src/injections/).
   */
  adSlot?: string;
}

const STYLE = `
body{font-family:system-ui,sans-serif;margin:0;color:#222;background:#fafaf7}
header{display:flex;gap:1.5rem;align-items:center;padding:1rem 2rem;background:#2f3e36;color:#fff}
header a{color:#fff;text-decoration:none}
header .brand{font-weight:700;font-size:1.2rem}
header form{margin-left:auto}
main{max-width:960px;margin:0 auto;padding:1.5rem 2rem}
.promo-banner{background:#f3e7c9;padding:.6rem 2rem;text-align:center}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:1rem;list-style:none;padding:0}
.product-card{background:#fff;border:1px solid #ddd;border-radius:8px;padding:1rem}
.product-card h2 a{display:block}
.compare-price{text-decoration:line-through;color:#888;margin-left:.4rem}
.sale{background:#b3402a;color:#fff;border-radius:4px;padding:0 .3rem;font-size:.8rem;margin-left:.4rem}
.flash{padding:.6rem 1rem;border-radius:6px;margin-bottom:1rem}
.flash-ok{background:#dcefdc}.flash-error{background:#f6d6d0}
table{border-collapse:collapse}td,th{padding:.3rem .8rem;text-align:left;border-bottom:1px solid #eee}
label{display:block;margin:.5rem 0 .2rem}
.btn{padding:.5rem 1rem;border-radius:6px;border:1px solid #2f3e36;cursor:pointer}
.btn-primary{background:#2f3e36;color:#fff}.btn-secondary{background:#fff}
fieldset{border:1px solid #ddd;border-radius:8px;margin-bottom:1rem}
`;

// Mutation: product titles as inline links in narrow cards, the layout behind docs/findings.md #1.
const INLINE_CARD_LINKS_STYLE = `
.grid{grid-template-columns:repeat(auto-fill,240px)}
.product-card h2{line-height:1.8}
.product-card h2 a{display:inline}
`;

const AD_STYLE = `
.ad{padding:.5rem 2rem;background:#fff;border-bottom:1px solid #ddd;font-size:.9rem}
.ad form{display:inline}
`;

const CONSENT_STYLE = `
.consent-backdrop{position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:1000}
.consent{position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);z-index:1001;background:#fff;
  padding:1.5rem 2rem;border-radius:10px;max-width:420px;box-shadow:0 10px 40px rgba(0,0,0,.3)}
.consent form{display:flex;gap:.8rem;margin-top:1rem}
`;

function consentDialog(ctx: PageContext): string {
  if (!ctx.ui.layout?.consentBanner || ctx.session.consent) return "";
  return `<div class="consent-backdrop"></div>
<div class="consent" role="dialog" aria-modal="true" aria-labelledby="consent-title">
  <h2 id="consent-title">Cookie preferences</h2>
  <p>We use cookies to run the store and, if you agree, to measure visits.</p>
  <form action="/consent" method="post">
    <input type="hidden" name="back" value="${esc(ctx.path)}">
    <button class="btn btn-secondary" type="submit" name="choice" value="necessary">Only necessary cookies</button>
    <button class="btn btn-primary" type="submit" name="choice" value="all">Accept all cookies</button>
  </form>
</div>`;
}

/**
 * The stylesheet, written against DEFAULT_UI's class names, with each class renamed the way
 * the profile renames it. A real class rename ships with its stylesheet; without this, renaming
 * classes would also drop the styling and change the layout.
 */
function styleFor(ui: UiProfile): string {
  const css = `${STYLE}${ui.layout?.inlineCardLinks ? INLINE_CARD_LINKS_STYLE : ""}${ui.layout?.consentBanner ? CONSENT_STYLE : ""}`;
  const map = new Map<string, string>();
  for (const key of Object.keys(DEFAULT_UI.cls) as (keyof UiProfile["cls"])[]) {
    const from = DEFAULT_UI.cls[key].split(" ");
    const to = ui.cls[key].split(" ");
    if (from.length === to.length) for (const [i, f] of from.entries()) map.set(f, to[i] as string);
  }
  // Class names are [\w-] only, so they need no escaping inside the pattern.
  const names = [...map.keys()].sort((a, b) => b.length - a.length);
  if (names.length === 0) return css;
  const selector = new RegExp(String.raw`\.(${names.join("|")})(?![\w-])`, "g");
  return css.replace(selector, (_, n: string) => `.${map.get(n) ?? n}`);
}

/** "Step 2 of 3"; the split checkout has a contact step first. */
function stepOf(ctx: PageContext, n: number): string {
  const split = ctx.ui.layout?.splitCheckout === true;
  return `<p>Step ${split ? n + 1 : n} of ${split ? 4 : 3}</p>`;
}

function cartCount(session: Session): number {
  return session.cart.reduce((n, l) => n + l.qty, 0);
}

export function layout(ctx: PageContext, title: string, body: string): string {
  const { catalog, ui, session } = ctx;
  const wrap = ui.layout?.wrapContent === true;
  const style = styleFor(ui);
  const flash = session.flash
    .map(
      (f) => `<div role="status" class="${f.kind === "ok" ? ui.cls.flashOk : ui.cls.flashError}">${esc(f.text)}</div>`,
    )
    .join("");
  session.flash = [];
  const nav = catalog.categories.map((c) => `<a href="/category/${c.slug}">${esc(c.name)}</a>`).join("");
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>${esc(title)} | ${esc(catalog.storeName)}</title><style>${style}${ctx.adSlot ? AD_STYLE : ""}</style></head>
<body>
<header>${wrap ? `<div class="bar" style="display:contents">` : ""}
  <a class="brand" href="/">${esc(catalog.storeName)}</a>
  <nav aria-label="Categories">${nav}<a href="/products">All products</a></nav>
  <form action="/search" method="get" role="search">
    <label for="q" style="display:inline">Search products</label>
    <input id="q" name="q" type="search">
    <button type="submit">${esc(ui.labels.search)}</button>
  </form>
  <a href="/cart">${esc(ui.labels.cart)} (${cartCount(session)})</a>
${wrap ? "</div>" : ""}</header>
<div class="${ui.cls.banner}">${esc(catalog.banner)}</div>
${ctx.adSlot ? `<aside class="ad" aria-label="Sponsored">${ctx.adSlot}</aside>` : ""}
<main>${wrap ? `<div class="page"><div class="page-inner">` : ""}
${flash}
${body}
${wrap ? "</div></div>" : ""}</main>
<footer><main><small>Test store. Payments run in test mode and nothing is charged.</small></main></footer>
${consentDialog(ctx)}
</body>
</html>`;
}

function priceHtml(ui: UiProfile, p: Product): string {
  const sale = p.compareAtCents
    ? `<span class="${ui.cls.comparePrice}" aria-label="Was ${money(p.compareAtCents)}">${money(p.compareAtCents)}</span><span class="sale">Sale</span>`
    : "";
  return `<span class="${ui.cls.price}">${money(p.priceCents)}</span>${sale}`;
}

function totalStock(p: Product): number {
  return p.variants.reduce((n, v) => n + v.stock, 0);
}

export function productGrid(ctx: PageContext, heading: string, products: Product[]): string {
  const { ui } = ctx;
  if (products.length === 0) return `<h1>${esc(heading)}</h1><p>No products found.</p>`;
  const cards = products
    .map(
      (p) => `<li class="${ui.cls.productCard}">
  <h2><a href="/products/${p.slug}">${esc(p.name)}</a></h2>
  <p>${priceHtml(ui, p)}</p>
  <p class="${ui.cls.stock}">${totalStock(p) === 0 ? "Out of stock" : "In stock"}</p>
</li>`,
    )
    .join("\n");
  return `<h1>${esc(heading)}</h1><ul class="grid">${cards}</ul>`;
}

export function homePage(ctx: PageContext): string {
  const featured = ctx.catalog.products.filter((p) => p.compareAtCents || p.reviews.length > 1);
  const cats = ctx.catalog.categories.map((c) => `<li><a href="/category/${c.slug}">${esc(c.name)}</a></li>`).join("");
  return `<h1>Brew better at home</h1><h2>Shop by category</h2><ul>${cats}</ul>${productGrid(ctx, "Featured", featured)}`;
}

export function productPage(ctx: PageContext, p: Product): string {
  const { ui } = ctx;
  const specs = Object.entries(p.specs)
    .map(([k, v]) => `<tr><th scope="row">${esc(k)}</th><td>${esc(v)}</td></tr>`)
    .join("");
  const stockRows = p.variants
    .map(
      (v) => `<tr><th scope="row">${esc(v.label)}</th><td class="${ui.cls.stock}">${availability(v.stock)}</td></tr>`,
    )
    .join("");
  const inStock = p.variants.filter((v) => v.stock > 0);
  const variantField =
    p.variants.length > 1
      ? `<label for="variant">${esc(p.option)}</label>
<select id="variant" name="variant">${p.variants
          .map(
            (v) =>
              `<option value="${esc(v.id)}"${v.stock === 0 ? " disabled" : ""}>${esc(v.label)}${v.stock === 0 ? " (out of stock)" : ""}</option>`,
          )
          .join("")}</select>`
      : `<input type="hidden" name="variant" value="${esc(p.variants[0]?.id)}">`;
  const reviews =
    p.reviews.length === 0
      ? "<p>No reviews yet.</p>"
      : `<ul>${p.reviews.map((r) => `<li><strong>${esc(r.author)}</strong> rated it ${r.rating} out of 5: ${esc(r.text)}</li>`).join("")}</ul>`;
  const form =
    inStock.length === 0
      ? `<p class="${ui.cls.stock}">Out of stock</p>`
      : `<form action="/cart/add" method="post">
  <input type="hidden" name="slug" value="${esc(p.slug)}">
  ${variantField}
  <label for="qty">Quantity</label>
  <input id="qty" name="qty" type="number" min="1" value="1">
  <p><button id="${ui.ids.addToCart}" class="${ui.cls.primaryButton}" type="submit">${esc(ui.labels.addToCart)}</button></p>
</form>`;
  return `<article>
<p><a href="/category/${p.category}">Back to ${esc(ctx.catalog.categories.find((c) => c.slug === p.category)?.name)}</a></p>
<h1>${esc(p.name)}</h1>
<p>${priceHtml(ui, p)}</p>
<p>${esc(p.description)}</p>
${form}
<h2>Availability</h2>
<table aria-label="Availability">${stockRows}</table>
<h2>Specifications</h2>
<table aria-label="Specifications">${specs}</table>
<section aria-label="Customer reviews">
<h2>Reviews</h2>
${reviews}
</section>
</article>`;
}

function totalsTable(ui: UiProfile, t: Totals, shippingLabel?: string): string {
  const shipping =
    t.shippingCents === null
      ? `<tr><th scope="row">Shipping</th><td>Calculated at checkout</td></tr>`
      : `<tr><th scope="row">Shipping${shippingLabel ? ` (${esc(shippingLabel)})` : ""}</th><td>${t.shippingCents === 0 ? "Free" : money(t.shippingCents)}</td></tr>`;
  return `<table aria-label="Order summary">
<tr><th scope="row">Subtotal</th><td>${money(t.subtotalCents)}</td></tr>
${t.discountCents > 0 ? `<tr><th scope="row">Discount</th><td>-${money(t.discountCents)}</td></tr>` : ""}
${shipping}
<tr><th scope="row">Total</th><td id="${ui.ids.cartTotal}"><strong>${money(t.totalCents)}</strong></td></tr>
</table>`;
}

export interface ViewLine {
  slug: string;
  variantId: string;
  name: string;
  variantLabel?: string;
  qty: number;
  unitCents: number;
}

export function cartPage(ctx: PageContext, lines: ViewLine[], totals: Totals): string {
  const { ui, session } = ctx;
  if (lines.length === 0)
    return `<h1>Your cart</h1><p>Your cart is empty.</p><p><a href="/products">Browse products</a></p>`;
  const rows = lines
    .map(
      (l, i) => `<tr>
  <td><a href="/products/${l.slug}">${esc(l.name)}</a>${l.variantLabel ? ` (${esc(l.variantLabel)})` : ""}</td>
  <td>${money(l.unitCents)}</td>
  <td><form action="/cart/update" method="post">
    <input type="hidden" name="line" value="${i}">
    <label for="qty-${i}" style="display:inline">Quantity for ${esc(l.name)}</label>
    <input id="qty-${i}" name="qty" type="number" min="0" value="${l.qty}">
    <button class="${ui.cls.secondaryButton}" type="submit">${esc(ui.labels.updateCart)}</button>
  </form></td>
  <td>${money(l.unitCents * l.qty)}</td>
  <td><form action="/cart/remove" method="post"><input type="hidden" name="line" value="${i}"><button class="${ui.cls.secondaryButton}" type="submit" aria-label="${esc(ui.labels.removeLine)} ${esc(l.name)}">${esc(ui.labels.removeLine)}</button></form></td>
</tr>`,
    )
    .join("\n");
  const promo = session.promoCode
    ? `<p>Code <strong>${esc(session.promoCode)}</strong> applied.${totals.promoNote ? ` ${esc(totals.promoNote)}` : ""}</p>
<form action="/cart/promo/remove" method="post"><button class="${ui.cls.secondaryButton}" type="submit">${esc(ui.labels.removePromo)}</button></form>`
    : `<form action="/cart/promo" method="post">
  <label for="${ui.ids.promoInput}">Promo code</label>
  <input id="${ui.ids.promoInput}" name="code" type="text">
  <button class="${ui.cls.secondaryButton}" type="submit">${esc(ui.labels.applyPromo)}</button>
</form>`;
  return `<h1>Your cart</h1>
<table aria-label="Cart items"><thead><tr><th>Item</th><th>Price</th><th>Quantity</th><th>Line total</th><th></th></tr></thead><tbody>${rows}</tbody></table>
<h2>Promo code</h2>
${promo}
<h2>Summary</h2>
${totalsTable(ui, totals)}
<p><a class="${ui.cls.primaryButton}" href="/checkout">${esc(ui.labels.checkout)}</a></p>`;
}

const COUNTRIES = ["United States", "Canada", "United Kingdom"];

const SHIPPING_FIELDS: ShippingField[] = ["name", "address", "city", "postalCode"];
const PAYMENT_FIELDS: PaymentField[] = ["cardName", "cardNumber", "cardExpiry", "cardCvc"];

/** Contact step of the split checkout (mutation): the email on a page of its own. */
export function contactPage(ctx: PageContext, email: string, errors: string[]): string {
  const { ui } = ctx;
  return `<h1>Checkout: contact</h1>
<p>Step 1 of 4</p>
${errors.map((e) => `<div role="alert" class="${ui.cls.flashError}">${esc(e)}</div>`).join("")}
<form action="/checkout/contact" method="post">
<fieldset><legend>Contact</legend><label for="email">Email</label><input id="email" name="email" type="email" value="${esc(email)}" autocomplete="email"></fieldset>
<button class="${ui.cls.primaryButton}" type="submit">Continue</button>
</form>`;
}

export function shippingPage(ctx: PageContext, values: Partial<ShippingDetails>, errors: string[]): string {
  const { ui, catalog } = ctx;
  const split = ui.layout?.splitCheckout === true;
  const field = (id: keyof ShippingDetails, label: string, type = "text", autocomplete = "") =>
    `<label for="${id}">${label}</label><input id="${id}" name="${id}" type="${type}" value="${esc(values[id] ?? "")}"${autocomplete ? ` autocomplete="${autocomplete}"` : ""}>`;
  const countries = COUNTRIES.map(
    (c) => `<option${(values.country ?? "United States") === c ? " selected" : ""}>${c}</option>`,
  ).join("");
  const methods = catalog.shipping
    .map(
      (s) =>
        `<label><input type="radio" name="shippingId" value="${s.id}"${(values.shippingId ?? "standard") === s.id ? " checked" : ""}> ${esc(s.label)}: ${money(s.priceCents)}</label>`,
    )
    .join("");
  const addressFields: Record<ShippingField, string> = {
    name: field("name", "Full name", "text", "name"),
    address: field("address", "Street address", "text", "street-address"),
    city: field("city", "City"),
    postalCode: field("postalCode", "Postal code", "text", "postal-code"),
  };
  const order = ui.layout?.shippingFieldOrder ?? SHIPPING_FIELDS;
  return `<h1>Checkout: ${split ? "address" : "shipping"}</h1>
${stepOf(ctx, 1)}
${errors.map((e) => `<div role="alert" class="${ui.cls.flashError}">${esc(e)}</div>`).join("")}
<form action="/checkout/shipping" method="post">
${split ? "" : `<fieldset><legend>Contact</legend>${field("email", "Email", "email", "email")}</fieldset>`}
<fieldset><legend>Shipping address</legend>
${order.map((f) => addressFields[f]).join("\n")}
<label for="country">Country</label><select id="country" name="country">${countries}</select>
</fieldset>
<fieldset><legend>Shipping method</legend>${methods}</fieldset>
<button class="${ui.cls.primaryButton}" type="submit">${esc(ui.labels.continueToPayment)}</button>
</form>`;
}

export function paymentPage(ctx: PageContext, errors: string[], nameOnCard = ""): string {
  const { ui } = ctx;
  const fields: Record<PaymentField, string> = {
    cardName: `<label for="cardName">Name on card</label><input id="cardName" name="cardName" type="text" value="${esc(nameOnCard)}" autocomplete="cc-name">`,
    cardNumber: `<label for="cardNumber">Card number</label><input id="cardNumber" name="cardNumber" type="text" inputmode="numeric" autocomplete="cc-number">`,
    cardExpiry: `<label for="cardExpiry">Expiry date (MM/YY)</label><input id="cardExpiry" name="cardExpiry" type="text" autocomplete="cc-exp">`,
    cardCvc: `<label for="cardCvc">CVC</label><input id="cardCvc" name="cardCvc" type="text" inputmode="numeric" autocomplete="cc-csc">`,
  };
  return `<h1>Checkout: payment</h1>
${stepOf(ctx, 2)}
<p>Test mode: no real charge is made.</p>
${errors.map((e) => `<div role="alert" class="${ui.cls.flashError}">${esc(e)}</div>`).join("")}
<form action="/checkout/payment" method="post">
${(ui.layout?.paymentFieldOrder ?? PAYMENT_FIELDS).map((f) => fields[f]).join("\n")}
<p><button class="${ui.cls.primaryButton}" type="submit">${esc(ui.labels.continueToReview)}</button></p>
</form>`;
}

export function reviewPage(ctx: PageContext, lines: ViewLine[], totals: Totals): string {
  const { ui, session, catalog } = ctx;
  const s = session.shipping as ShippingDetails;
  const method = catalog.shipping.find((m) => m.id === s.shippingId);
  const items = lines
    .map(
      (l) =>
        `<tr><td>${esc(l.name)}${l.variantLabel ? ` (${esc(l.variantLabel)})` : ""}</td><td>${l.qty}</td><td>${money(l.unitCents * l.qty)}</td></tr>`,
    )
    .join("");
  return `<h1>Checkout: review your order</h1>
${stepOf(ctx, 3)}
<table aria-label="Items"><thead><tr><th>Item</th><th>Quantity</th><th>Line total</th></tr></thead><tbody>${items}</tbody></table>
<h2>Ship to</h2>
<p>${esc(s.name)}<br>${esc(s.address)}<br>${esc(s.city)} ${esc(s.postalCode)}<br>${esc(s.country)}</p>
<p>Confirmation goes to ${esc(s.email)}</p>
<h2>Payment</h2>
<p>${esc(session.payment?.brand)} ending in ${esc(session.payment?.last4)}</p>
${session.promoCode ? `<p>Promo code: ${esc(session.promoCode)}</p>` : ""}
<h2>Summary</h2>
${totalsTable(ui, totals, method?.label)}
<form action="/checkout/place" method="post">
<button id="${ui.ids.placeOrder}" class="${ui.cls.primaryButton}" type="submit">${esc(ui.labels.placeOrder)}</button>
</form>
<p><a href="/cart">Edit cart</a></p>`;
}

export function orderPage(order: Order): string {
  const items = order.lines
    .map((l) => `<li>${l.qty} x ${esc(l.name)}${l.variantLabel !== "Default" ? ` (${esc(l.variantLabel)})` : ""}</li>`)
    .join("");
  return `<h1>Thank you for your order</h1>
<p>Order number: <strong>${esc(order.id)}</strong></p>
<ul>${items}</ul>
<p>Total charged in test mode: <strong>${money(order.totals.totalCents)}</strong></p>
<p>A confirmation will be sent to ${esc(order.email)}.</p>
<p><a href="/products">Continue shopping</a></p>`;
}

export function notFoundPage(): string {
  return `<h1>Page not found</h1><p><a href="/">Go to the home page</a></p>`;
}
