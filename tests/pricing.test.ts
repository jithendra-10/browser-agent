import { describe, expect, it } from "vitest";
import { availability, loadCatalog, money, priceCart } from "../src/store/catalog.js";
import { authorize } from "../src/store/payments.js";

const catalog = loadCatalog();

describe("priceCart", () => {
  const lines = [{ unitCents: 3600, qty: 1 }];

  it("prices without a code or shipping", () => {
    expect(priceCart(catalog, lines)).toEqual({
      subtotalCents: 3600,
      discountCents: 0,
      shippingCents: null,
      totalCents: 3600,
    });
  });

  it("rounds percent discounts to the cent", () => {
    // 10% of $33.33 is $3.333 -> $3.33
    expect(priceCart(catalog, [{ unitCents: 3333, qty: 1 }], "welcome10").discountCents).toBe(333);
    expect(priceCart(catalog, lines, "WELCOME10", "standard")).toMatchObject({
      discountCents: 360,
      shippingCents: 599,
      totalCents: 3839,
    });
  });

  it("applies fixed codes only above their minimum", () => {
    expect(priceCart(catalog, [{ unitCents: 3800, qty: 2 }], "BREW5", "express").totalCents).toBe(7600 - 500 + 1499);
    const below = priceCart(catalog, [{ unitCents: 800, qty: 1 }], "BREW5");
    expect(below.discountCents).toBe(0);
    expect(below.promoNote).toMatch(/\$40\.00/);
  });

  it("gives free shipping on the standard method only", () => {
    const big = [{ unitCents: 15900, qty: 1 }];
    expect(priceCart(catalog, big, "FREESHIP", "standard").shippingCents).toBe(0);
    expect(priceCart(catalog, big, "FREESHIP", "express").shippingCents).toBe(1499);
  });

  it("ignores expired codes", () => {
    expect(priceCart(catalog, lines, "SUMMER20").discountCents).toBe(0);
  });
});

describe("display helpers", () => {
  it("formats money and stock", () => {
    expect(money(8599)).toBe("$85.99");
    expect(money(-360)).toBe("-$3.60");
    expect([0, 3, 4].map(availability)).toEqual(["Out of stock", "Only 3 left", "In stock"]);
  });
});

describe("test-mode payments", () => {
  const now = new Date("2026-12-04T00:00:00Z");
  const card = { name: "Ada", number: "4242 4242 4242 4242", expiry: "12/34", cvc: "123" };

  it("accepts the success card and keeps only the last four digits", () => {
    expect(authorize(card, now)).toEqual({ ok: true, last4: "4242", brand: "Visa" });
  });

  it("declines Stripe's decline cards and refuses real-looking numbers", () => {
    expect(authorize({ ...card, number: "4000000000000002" }, now)).toMatchObject({
      ok: false,
      error: "Your card was declined.",
    });
    expect(authorize({ ...card, number: "4111111111111111" }, now)).toMatchObject({ ok: false, field: "number" });
  });

  it("validates expiry and CVC", () => {
    expect(authorize({ ...card, expiry: "11/26" }, now)).toMatchObject({ ok: false, error: "Your card has expired." });
    expect(authorize({ ...card, expiry: "12/26" }, now)).toMatchObject({ ok: true });
    expect(authorize({ ...card, expiry: "13/30" }, now)).toMatchObject({ ok: false, field: "expiry" });
    expect(authorize({ ...card, cvc: "12" }, now)).toMatchObject({ ok: false, field: "cvc" });
  });
});
