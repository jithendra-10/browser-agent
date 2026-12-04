import { describe, expect, it } from "vitest";
import { runVariables } from "../src/agent/variables.js";
import { loadCatalog } from "../src/store/catalog.js";
import type { Order } from "../src/store/state.js";
import { buildSuite } from "../src/tasks/suite.js";

const catalog = loadCatalog();
const suite = buildSuite(catalog);
const ctx = { catalog, orders: [] as Order[], email: "x@example.test" };

describe("task suite", () => {
  it("has 10 uniquely named tasks covering every category", () => {
    expect(suite).toHaveLength(10);
    expect(new Set(suite.map((t) => t.id)).size).toBe(suite.length);
    expect(new Set(suite.map((t) => t.category))).toEqual(
      new Set(["price", "stock", "variants", "promo", "compare", "checkout"]),
    );
  });

  it("declares every %variable% its steps use, and only known ones", () => {
    const known = Object.keys(runVariables("x@example.test"));
    for (const t of suite) {
      const used = new Set(
        t.steps.flatMap((s) =>
          s.kind === "act" ? [...s.instruction.matchAll(/%(\w+)%/g)].map((m) => m[1] as string) : [],
        ),
      );
      expect(
        [...used].every((v) => t.variables?.includes(v)),
        t.id,
      ).toBe(true);
      expect(
        (t.variables ?? []).every((v) => known.includes(v)),
        t.id,
      ).toBe(true);
    }
  });

  it("starts every task with a deterministic page load", () => {
    for (const t of suite) expect(t.steps[0]?.kind, t.id).toBe("goto");
  });

  it("checkers accept the right answer and reject a wrong one", () => {
    const sale = suite.find((t) => t.id === "price-001-sale-kettle");
    expect(sale?.check({ price: { price: 89, originalPrice: 109 } }, ctx).pass).toBe(true);
    expect(sale?.check({ price: { price: 89, originalPrice: null } }, ctx).problems).toEqual([
      "original price: got null, want $109.00",
    ]);

    const sizes = suite.find((t) => t.id === "variants-001-apron-sizes");
    const right = [
      { label: "S", inStock: true },
      { label: "M", inStock: false },
      { label: "L", inStock: true },
      { label: "XL", inStock: true },
    ];
    expect(sizes?.check({ availability: { variants: right } }, ctx).pass).toBe(true);
    expect(sizes?.check({ availability: { variants: right.slice(0, 3) } }, ctx).pass).toBe(false);

    const expired = suite.find((t) => t.id === "promo-002-expired-code");
    expect(
      expired?.check({ promo: { accepted: false, message: "Code SUMMER20 has expired.", total: 32 } }, ctx).pass,
    ).toBe(true);
    expect(expired?.check({ promo: { accepted: false, message: "Something went wrong", total: 32 } }, ctx).pass).toBe(
      false,
    );
  });

  it("checkout checkers require exactly one matching order", () => {
    const t = suite.find((x) => x.id === "checkout-002-apron-promo-express");
    const order: Order = {
      id: "KC-1001",
      sessionId: "s",
      email: "x@example.test",
      name: "Ada Lovelace",
      address: "12 Analytical Way",
      city: "London",
      postalCode: "N1 9GU",
      country: "United States",
      shippingId: "express",
      promoCode: "BREW5",
      lines: [
        {
          slug: "linen-apron",
          variantId: "l",
          name: "Linen Barista Apron",
          variantLabel: "L",
          qty: 2,
          unitCents: 3800,
        },
      ],
      totals: { subtotalCents: 7600, discountCents: 500, shippingCents: 1499, totalCents: 8599 },
      cardLast4: "4242",
      createdAt: "",
    };
    const extracted = { confirmation: { orderNumber: "KC-1001", total: 85.99 } };
    expect(t?.check(extracted, { ...ctx, orders: [order] }).problems).toEqual([]);
    expect(t?.check(extracted, { ...ctx, orders: [] }).pass).toBe(false);
    expect(t?.check(extracted, { ...ctx, orders: [order, order] }).pass).toBe(false);
    expect(t?.check(extracted, { ...ctx, orders: [{ ...order, shippingId: "standard" }] }).problems).toContain(
      'shipping method: got "standard", want "express"',
    );
    // Given the values the agent typed, the checker also catches them typed into the wrong fields.
    const values = { fullName: "Ada Lovelace", street: "12 Analytical Way", city: "London", postalCode: "N1 9GU" };
    expect(t?.check(extracted, { ...ctx, values, orders: [order] }).problems).toEqual([]);
    const swapped = { ...order, address: "London", city: "12 Analytical Way" };
    expect(t?.check(extracted, { ...ctx, values, orders: [swapped] }).problems).toEqual([
      'street address: got "London", want "12 Analytical Way"',
      'city: got "12 Analytical Way", want "London"',
    ]);
  });
});
