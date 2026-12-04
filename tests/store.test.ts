import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadCatalog } from "../src/store/catalog.js";
import { type RunningStore, startStore } from "../src/store/server.js";

const catalog = loadCatalog();
let store: RunningStore;

beforeAll(async () => {
  store = await startStore({ catalog, adminToken: "secret-token" });
});
afterAll(async () => {
  await store.close();
});

/** A cookie-keeping client that does not follow redirects, so tests see them. */
function shopper() {
  let cookie = "";
  async function req(path: string, form?: Record<string, string>) {
    const res = await fetch(store.url + path, {
      method: form ? "POST" : "GET",
      redirect: "manual",
      headers: {
        cookie,
        ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}),
      },
      ...(form ? { body: new URLSearchParams(form).toString() } : {}),
    });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0] as string;
    return { status: res.status, location: res.headers.get("location"), html: await res.text() };
  }
  return { get: (p: string) => req(p), post: (p: string, f: Record<string, string>) => req(p, f) };
}

describe("store pages", () => {
  it("renders the catalog with prices, sale prices and stock", async () => {
    const s = shopper();
    const kettles = await s.get("/category/kettles");
    expect(kettles.status).toBe(200);
    expect(kettles.html).toContain("Precision Electric Kettle");
    const p = await s.get("/products/electric-kettle");
    expect(p.html).toContain("$89.00");
    expect(p.html).toContain("$109.00");
    const g = await s.get("/products/gooseneck-kettle");
    expect(g.html).toMatch(/Copper<\/th><td class="stock">Only 3 left/);
    expect(g.html).toMatch(/Matte Black<\/th><td class="stock">Out of stock/);
    expect((await s.get("/products/nope")).status).toBe(404);
  });

  it("searches by name", async () => {
    const r = await shopper().get("/search?q=burr");
    expect(r.html).toContain("Hand Burr Grinder");
    expect(r.html).toContain("Electric Burr Grinder");
    expect(r.html).not.toContain("Compact Blade Grinder");
  });

  it("escapes user input", async () => {
    const r = await shopper().get(`/search?q=${encodeURIComponent("<script>x</script>")}`);
    expect(r.html).not.toContain("<script>x");
    expect(r.html).toContain("&lt;script&gt;");
  });
});

describe("cart and promos", () => {
  it("refuses out-of-stock variants and quantities above stock", async () => {
    const s = shopper();
    await s.post("/cart/add", { slug: "gooseneck-kettle", variant: "matte-black", qty: "1" });
    expect((await s.get("/products/gooseneck-kettle")).html).toContain("is out of stock");
    await s.post("/cart/add", { slug: "gooseneck-kettle", variant: "copper", qty: "4" });
    expect((await s.get("/products/gooseneck-kettle")).html).toContain("Only 3 of");
    expect((await s.get("/cart")).html).toContain("Your cart is empty");
  });

  it("applies a percent code, rejects expired and unknown codes", async () => {
    const s = shopper();
    await s.post("/cart/add", { slug: "mug-set", variant: "slate", qty: "1" });
    await s.post("/cart/promo", { code: "summer20" });
    expect((await s.get("/cart")).html).toContain("Code SUMMER20 has expired.");
    await s.post("/cart/promo", { code: "NOPE" });
    expect((await s.get("/cart")).html).toContain("Code NOPE is not valid.");
    await s.post("/cart/promo", { code: "WELCOME10" });
    const cart = (await s.get("/cart")).html;
    expect(cart).toContain("-$3.60");
    expect(cart).toMatch(/id="cart-total"><strong>\$32\.40/);
  });

  it("explains when a code's minimum is not met", async () => {
    const s = shopper();
    await s.post("/cart/add", { slug: "paper-filters", variant: "size-2", qty: "1" });
    await s.post("/cart/promo", { code: "BREW5" });
    expect((await s.get("/cart")).html).toContain("BREW5 needs a subtotal of $40.00 or more.");
  });
});

describe("checkout", () => {
  it("runs shipping, payment and review, then records the order", async () => {
    const s = shopper();
    expect((await s.get("/checkout")).location).toBe("/cart");
    await s.post("/cart/add", { slug: "linen-apron", variant: "l", qty: "2" });
    await s.post("/cart/promo", { code: "BREW5" });
    const bad = await s.post("/checkout/shipping", { email: "nope", shippingId: "standard" });
    expect(bad.status).toBe(400);
    expect(bad.html).toContain("Enter a valid email address.");
    const ok = await s.post("/checkout/shipping", {
      email: "buyer@example.test",
      name: "Ada",
      address: "1 Way",
      city: "London",
      postalCode: "N1",
      country: "United Kingdom",
      shippingId: "express",
    });
    expect(ok.location).toBe("/checkout/payment");
    const declined = await s.post("/checkout/payment", {
      cardName: "Ada",
      cardNumber: "4000 0000 0000 0002",
      cardExpiry: "12/34",
      cardCvc: "123",
    });
    expect(declined.html).toContain("Your card was declined.");
    expect((await s.get("/checkout/review")).location).toBe("/checkout/payment");
    await s.post("/checkout/payment", {
      cardName: "Ada",
      cardNumber: "4242424242424242",
      cardExpiry: "12/34",
      cardCvc: "123",
    });
    const review = await s.get("/checkout/review");
    expect(review.html).toContain("Visa ending in 4242");
    expect(review.html).not.toContain("4242424242424242");
    // 2 x $38.00 - $5.00 + $14.99 express
    expect(review.html).toMatch(/id="cart-total"><strong>\$85\.99/);
    const placed = await s.post("/checkout/place", {});
    expect(placed.location).toMatch(/^\/orders\/KC-\d+$/);
    expect((await s.get(placed.location as string)).html).toContain("$85.99");
    expect((await s.get("/cart")).html).toContain("Your cart is empty");
    // Another shopper cannot see the order.
    expect((await shopper().get(placed.location as string)).status).toBe(404);

    const admin = await fetch(`${store.url}/__admin/orders?email=BUYER@example.test`, {
      headers: { "x-admin-token": "secret-token" },
    });
    const { orders } = (await admin.json()) as {
      orders: { totals: { totalCents: number }; promoCode: string; cardLast4: string }[];
    };
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({ promoCode: "BREW5", cardLast4: "4242", totals: { totalCents: 8599 } });
  });

  it("guards the admin API with the token", async () => {
    expect((await fetch(`${store.url}/__admin/orders`)).status).toBe(403);
    expect((await fetch(`${store.url}/__admin/orders`, { headers: { "x-admin-token": "wrong-token!" } })).status).toBe(
      403,
    );
  });
});
