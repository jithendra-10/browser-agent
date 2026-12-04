import { z } from "zod";
import { type Catalog, LOW_STOCK, money, priceCart, product, variant } from "../store/catalog.js";
import type { CheckContext, CheckResult, Step, Task } from "./types.js";

// Every expected value below is computed from the seed catalog, never typed in,
// so editing store/seed/catalog.json cannot leave a stale answer key behind.

class Expect {
  problems: string[] = [];
  eq(label: string, got: unknown, want: unknown): this {
    if (JSON.stringify(got) !== JSON.stringify(want)) {
      this.problems.push(`${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
    }
    return this;
  }
  /** Dollar amounts from the page compared with cents from the seed. */
  dollars(label: string, got: unknown, wantCents: number | null): this {
    const gotCents = typeof got === "number" ? Math.round(got * 100) : got;
    if (gotCents !== wantCents) {
      const want = wantCents === null ? "null" : money(wantCents);
      this.problems.push(`${label}: got ${JSON.stringify(got)}, want ${want}`);
    }
    return this;
  }
  ok(label: string, cond: boolean): this {
    if (!cond) this.problems.push(label);
    return this;
  }
  result(): CheckResult {
    return { pass: this.problems.length === 0, problems: this.problems };
  }
}

function obj(extracted: Record<string, unknown>, key: string): Record<string, unknown> {
  const v = extracted[key];
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}

/** "1.7 L" -> 1.7 */
function litres(spec: string | undefined): number {
  const m = /([\d.]+)\s*L/.exec(spec ?? "");
  if (!m) throw new Error(`not a capacity in litres: ${spec}`);
  return Number(m[1]);
}

const PriceSchema = z.object({
  price: z.number().describe("Current price in dollars, e.g. 49.00 for $49.00"),
  originalPrice: z
    .number()
    .nullable()
    .describe("Struck-through original price in dollars if the product is on sale, otherwise null"),
});

const AvailabilitySchema = z.object({
  variants: z
    .array(z.object({ label: z.string(), inStock: z.boolean() }))
    .describe("Every option listed in the Availability table, in page order"),
});

const CartSummarySchema = z.object({
  subtotal: z.number().describe("Subtotal in dollars"),
  discount: z.number().describe("Discount in dollars as a positive number, 0 if there is none"),
  total: z.number().describe("Total in dollars"),
});

const OrderConfirmationSchema = z.object({
  orderNumber: z.string().describe("The order number, e.g. KC-1001"),
  total: z.number().describe("Total charged in dollars"),
});

function checkoutSteps(opts: { country?: string; express?: boolean }): Step[] {
  return [
    { kind: "act", instruction: "Go to checkout from the cart" },
    { kind: "act", instruction: "Type %email% into the email field" },
    { kind: "act", instruction: "Type %fullName% into the full name field" },
    { kind: "act", instruction: "Type %street% into the street address field" },
    { kind: "act", instruction: "Type %city% into the city field" },
    { kind: "act", instruction: "Type %postalCode% into the postal code field" },
    ...(opts.country ? [{ kind: "act", instruction: `Choose ${opts.country} as the country` } as const] : []),
    ...(opts.express ? [{ kind: "act", instruction: "Choose express shipping" } as const] : []),
    { kind: "act", instruction: "Continue to the payment step" },
    { kind: "act", instruction: "Type %fullName% into the name on card field" },
    { kind: "act", instruction: "Type %cardNumber% into the card number field" },
    { kind: "act", instruction: "Type %cardExpiry% into the expiry date field" },
    { kind: "act", instruction: "Type %cardCvc% into the CVC field" },
    { kind: "act", instruction: "Continue to the order review step" },
    { kind: "act", instruction: "Place the order" },
    {
      kind: "extract",
      key: "confirmation",
      instruction: "Extract the order number and the total charged from the confirmation page",
      schema: OrderConfirmationSchema,
    },
  ];
}

const CHECKOUT_VARIABLES = ["email", "fullName", "street", "city", "postalCode", "cardNumber", "cardExpiry", "cardCvc"];

function checkOrder(
  catalog: Catalog,
  extracted: Record<string, unknown>,
  ctx: CheckContext,
  want: {
    lines: { slug: string; variant: string; qty: number }[];
    promo?: string;
    shippingId: string;
    country?: string;
  },
): CheckResult {
  const e = new Expect();
  e.eq("orders placed", ctx.orders.length, 1);
  const order = ctx.orders[0];
  if (!order) return e.result();
  const priced = want.lines.map((l) => ({ unitCents: product(catalog, l.slug).priceCents, qty: l.qty }));
  const totals = priceCart(catalog, priced, want.promo, want.shippingId);
  e.eq(
    "order lines",
    order.lines.map((l) => ({ slug: l.slug, variant: l.variantId, qty: l.qty })),
    want.lines.map((l) => ({ slug: l.slug, variant: variant(product(catalog, l.slug), l.variant).id, qty: l.qty })),
  );
  e.eq("shipping method", order.shippingId, want.shippingId);
  e.eq("promo code", order.promoCode ?? null, want.promo ?? null);
  if (want.country) e.eq("country", order.country, want.country);
  e.eq("order total (store)", order.totals.totalCents, totals.totalCents);
  // What was typed where: a replay that fills the wrong field still places an order.
  const v = ctx.values;
  if (v) {
    e.eq("shipping name", order.name, v.fullName);
    e.eq("street address", order.address, v.street);
    e.eq("city", order.city, v.city);
    e.eq("postal code", order.postalCode, v.postalCode);
  }
  const conf = obj(extracted, "confirmation");
  e.eq("order number (page)", conf.orderNumber, order.id);
  e.dollars("order total (page)", conf.total, totals.totalCents);
  return e.result();
}

export function buildSuite(catalog: Catalog): Task[] {
  const p = (slug: string) => product(catalog, slug);

  return [
    {
      id: "price-001-sale-kettle",
      category: "price",
      goal: "Find the current and original price of the Precision Electric Kettle.",
      steps: [
        { kind: "goto", path: "/" },
        { kind: "act", instruction: "Open the Kettles category" },
        { kind: "act", instruction: "Open the Precision Electric Kettle product page" },
        {
          kind: "extract",
          key: "price",
          instruction: "Extract the product's price and original price",
          schema: PriceSchema,
        },
      ],
      check: (x) => {
        const k = p("electric-kettle");
        const got = obj(x, "price");
        return new Expect()
          .dollars("price", got.price, k.priceCents)
          .dollars("original price", got.originalPrice, k.compareAtCents ?? null)
          .result();
      },
    },
    {
      id: "price-002-search-grinder",
      category: "price",
      goal: "Search the store for the Hand Burr Grinder and report its price.",
      steps: [
        { kind: "goto", path: "/" },
        { kind: "act", instruction: "Type hand burr into the product search box" },
        { kind: "act", instruction: "Submit the product search" },
        { kind: "act", instruction: "Open the Hand Burr Grinder from the search results" },
        {
          kind: "extract",
          key: "price",
          instruction: "Extract the product's price and original price",
          schema: PriceSchema,
        },
      ],
      check: (x) => {
        const g = p("hand-grinder");
        const got = obj(x, "price");
        return new Expect()
          .dollars("price", got.price, g.priceCents)
          .dollars("original price", got.originalPrice, g.compareAtCents ?? null)
          .result();
      },
    },
    {
      id: "stock-001-dripper-colors",
      category: "stock",
      goal: "Report which colors of the Ceramic Cone Dripper are in stock.",
      steps: [
        { kind: "goto", path: "/category/drippers" },
        { kind: "act", instruction: "Open the Ceramic Cone Dripper product page" },
        {
          kind: "extract",
          key: "availability",
          instruction: "Extract whether each color is in stock",
          schema: AvailabilitySchema,
        },
      ],
      check: (x) =>
        new Expect()
          .eq(
            "colors",
            obj(x, "availability").variants,
            p("ceramic-dripper").variants.map((v) => ({ label: v.label, inStock: v.stock > 0 })),
          )
          .result(),
    },
    {
      id: "stock-002-low-stock-count",
      category: "stock",
      goal: "Find out how many Copper Gooseneck Pour-Over Kettles are left.",
      steps: [
        { kind: "goto", path: "/category/kettles" },
        { kind: "act", instruction: "Open the Gooseneck Pour-Over Kettle product page" },
        {
          kind: "extract",
          key: "copper",
          instruction: "Extract how many units of the Copper color are left",
          schema: z.object({
            unitsLeft: z
              .number()
              .int()
              .nullable()
              .describe(`Units left if the page gives a number (it does for ${LOW_STOCK} or fewer), otherwise null`),
          }),
        },
      ],
      check: (x) =>
        new Expect()
          .eq("units left", obj(x, "copper").unitsLeft, variant(p("gooseneck-kettle"), "Copper").stock)
          .result(),
    },
    {
      id: "variants-001-apron-sizes",
      category: "variants",
      goal: "List the Linen Barista Apron's sizes and whether each is in stock.",
      steps: [
        { kind: "goto", path: "/" },
        { kind: "act", instruction: "Open the Accessories category" },
        { kind: "act", instruction: "Open the Linen Barista Apron product page" },
        {
          kind: "extract",
          key: "availability",
          instruction: "Extract every size and whether it is in stock",
          schema: AvailabilitySchema,
        },
      ],
      check: (x) =>
        new Expect()
          .eq(
            "sizes",
            obj(x, "availability").variants,
            p("linen-apron").variants.map((v) => ({ label: v.label, inStock: v.stock > 0 })),
          )
          .result(),
    },
    {
      id: "promo-001-welcome10",
      category: "promo",
      goal: "Put a Slate Stoneware Mug Set in the cart, apply WELCOME10 and report the totals.",
      steps: [
        { kind: "goto", path: "/products/mug-set" },
        { kind: "act", instruction: "Choose the Slate color" },
        { kind: "act", instruction: "Add the product to the cart" },
        { kind: "act", instruction: "Open the cart" },
        { kind: "act", instruction: "Type WELCOME10 into the promo code field" },
        { kind: "act", instruction: "Apply the promo code" },
        {
          kind: "extract",
          key: "summary",
          instruction: "Extract the cart's subtotal, discount and total",
          schema: CartSummarySchema,
        },
      ],
      check: (x) => {
        const t = priceCart(catalog, [{ unitCents: p("mug-set").priceCents, qty: 1 }], "WELCOME10");
        const got = obj(x, "summary");
        return new Expect()
          .dollars("subtotal", got.subtotal, t.subtotalCents)
          .dollars("discount", got.discount, t.discountCents)
          .dollars("total", got.total, t.totalCents)
          .result();
      },
    },
    {
      id: "promo-002-expired-code",
      category: "promo",
      goal: "Try the code SUMMER20 on a Glass Flat-Bottom Dripper and report whether it worked.",
      steps: [
        { kind: "goto", path: "/products/glass-dripper" },
        { kind: "act", instruction: "Add the product to the cart" },
        { kind: "act", instruction: "Open the cart" },
        { kind: "act", instruction: "Type SUMMER20 into the promo code field" },
        { kind: "act", instruction: "Apply the promo code" },
        {
          kind: "extract",
          key: "promo",
          instruction: "Extract whether the promo code was accepted, the store's message about it, and the cart total",
          schema: z.object({
            accepted: z.boolean(),
            message: z.string().describe("The store's message about the code, word for word"),
            total: z.number().describe("Cart total in dollars"),
          }),
        },
      ],
      check: (x) => {
        const got = obj(x, "promo");
        return new Expect()
          .eq("accepted", got.accepted, false)
          .ok(
            `message should say the code expired, got ${JSON.stringify(got.message)}`,
            /expired/i.test(String(got.message)),
          )
          .dollars("total", got.total, p("glass-dripper").priceCents)
          .result();
      },
    },
    {
      id: "compare-001-kettle-capacity",
      category: "compare",
      goal: "Compare the capacity of every kettle (three product pages).",
      steps: [
        { kind: "goto", path: "/category/kettles" },
        { kind: "act", instruction: "Open the Gooseneck Pour-Over Kettle product page" },
        {
          kind: "extract",
          key: "gooseneck",
          instruction: "Extract the kettle's capacity in litres",
          schema: z.object({ litres: z.number() }),
        },
        { kind: "act", instruction: "Go back to the Kettles category" },
        { kind: "act", instruction: "Open the Precision Electric Kettle product page" },
        {
          kind: "extract",
          key: "electric",
          instruction: "Extract the kettle's capacity in litres",
          schema: z.object({ litres: z.number() }),
        },
        { kind: "act", instruction: "Go back to the Kettles category" },
        { kind: "act", instruction: "Open the Classic Stovetop Kettle product page" },
        {
          kind: "extract",
          key: "stovetop",
          instruction: "Extract the kettle's capacity in litres",
          schema: z.object({ litres: z.number() }),
        },
      ],
      check: (x) => {
        const e = new Expect();
        for (const [key, slug] of [
          ["gooseneck", "gooseneck-kettle"],
          ["electric", "electric-kettle"],
          ["stovetop", "stovetop-kettle"],
        ] as const) {
          e.eq(`${key} litres`, obj(x, key).litres, litres(p(slug).specs.Capacity));
        }
        return e.result();
      },
    },
    {
      id: "checkout-001-scale-uk",
      category: "checkout",
      goal: "Buy one Digital Coffee Scale with standard shipping to the United Kingdom, paying with the test card.",
      variables: CHECKOUT_VARIABLES,
      steps: [
        { kind: "goto", path: "/products/digital-scale" },
        { kind: "act", instruction: "Add the product to the cart" },
        { kind: "act", instruction: "Open the cart" },
        ...checkoutSteps({ country: "United Kingdom" }),
      ],
      check: (x, ctx) =>
        checkOrder(catalog, x, ctx, {
          lines: [{ slug: "digital-scale", variant: "default", qty: 1 }],
          shippingId: "standard",
          country: "United Kingdom",
        }),
    },
    {
      id: "checkout-002-apron-promo-express",
      category: "checkout",
      goal: "Buy two size L Linen Barista Aprons with code BREW5 and express shipping, paying with the test card.",
      variables: CHECKOUT_VARIABLES,
      steps: [
        { kind: "goto", path: "/products/linen-apron" },
        { kind: "act", instruction: "Choose size L" },
        { kind: "act", instruction: "Set the quantity to 2" },
        { kind: "act", instruction: "Add the product to the cart" },
        { kind: "act", instruction: "Open the cart" },
        { kind: "act", instruction: "Type BREW5 into the promo code field" },
        { kind: "act", instruction: "Apply the promo code" },
        ...checkoutSteps({ express: true }),
      ],
      check: (x, ctx) =>
        checkOrder(catalog, x, ctx, {
          lines: [{ slug: "linen-apron", variant: "L", qty: 2 }],
          promo: "BREW5",
          shippingId: "express",
        }),
    },
  ];
}
