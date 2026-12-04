import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const VariantSchema = z.object({
  id: z.string(),
  label: z.string(),
  stock: z.number().int().nonnegative(),
});

const ProductSchema = z.object({
  slug: z.string(),
  name: z.string(),
  category: z.string(),
  priceCents: z.number().int().positive(),
  compareAtCents: z.number().int().positive().optional(),
  description: z.string(),
  specs: z.record(z.string(), z.string()),
  /** Name of the variant option ("Color", "Size"). Absent when the product has one variant. */
  option: z.string().optional(),
  variants: z.array(VariantSchema).min(1),
  reviews: z.array(z.object({ author: z.string(), rating: z.number().int(), text: z.string() })),
});

const PromoSchema = z.object({
  code: z.string(),
  kind: z.enum(["percent", "fixed", "free_shipping"]),
  value: z.number().int().nonnegative(),
  minSubtotalCents: z.number().int().nonnegative(),
  active: z.boolean(),
  label: z.string(),
});

const CatalogSchema = z.object({
  storeName: z.string(),
  currency: z.literal("USD"),
  categories: z.array(z.object({ slug: z.string(), name: z.string() })),
  products: z.array(ProductSchema),
  promos: z.array(PromoSchema),
  shipping: z.array(z.object({ id: z.string(), label: z.string(), priceCents: z.number().int() })),
  banner: z.string(),
});

export type Variant = z.infer<typeof VariantSchema>;
export type Product = z.infer<typeof ProductSchema>;
export type Promo = z.infer<typeof PromoSchema>;
export type Catalog = z.infer<typeof CatalogSchema>;

export const SEED_PATH = fileURLToPath(new URL("../../store/seed/catalog.json", import.meta.url));

export function loadCatalog(path: string = SEED_PATH): Catalog {
  const catalog = CatalogSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  const slugs = new Set<string>();
  for (const p of catalog.products) {
    if (slugs.has(p.slug)) throw new Error(`duplicate product slug: ${p.slug}`);
    slugs.add(p.slug);
    if (!catalog.categories.some((c) => c.slug === p.category)) {
      throw new Error(`${p.slug}: unknown category ${p.category}`);
    }
    if (p.variants.length > 1 && !p.option) throw new Error(`${p.slug}: variants need an option name`);
  }
  return catalog;
}

export function product(catalog: Catalog, slug: string): Product {
  const p = catalog.products.find((x) => x.slug === slug);
  if (!p) throw new Error(`unknown product: ${slug}`);
  return p;
}

export function variant(p: Product, idOrLabel: string): Variant {
  const v = p.variants.find((x) => x.id === idOrLabel || x.label === idOrLabel);
  if (!v) throw new Error(`${p.slug}: unknown variant ${idOrLabel}`);
  return v;
}

export function promo(catalog: Catalog, code: string): Promo | undefined {
  return catalog.promos.find((x) => x.code === code.trim().toUpperCase());
}

export const LOW_STOCK = 3;

export function availability(stock: number): string {
  if (stock === 0) return "Out of stock";
  if (stock <= LOW_STOCK) return `Only ${stock} left`;
  return "In stock";
}

export function money(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  return `${sign}$${(Math.abs(cents) / 100).toFixed(2)}`;
}

export interface PricedLine {
  unitCents: number;
  qty: number;
}

export interface Totals {
  subtotalCents: number;
  discountCents: number;
  /** null until a shipping method is chosen. */
  shippingCents: number | null;
  totalCents: number;
  /** Why an applied code gives nothing right now, e.g. subtotal below its minimum. */
  promoNote?: string;
}

/**
 * The single pricing rule for the cart, the review page and the task checkers.
 * Percent discounts round to the nearest cent; fixed discounts never exceed the subtotal;
 * free shipping applies to the standard method only.
 */
export function priceCart(catalog: Catalog, lines: PricedLine[], promoCode?: string, shippingId?: string): Totals {
  const subtotalCents = lines.reduce((sum, l) => sum + l.unitCents * l.qty, 0);
  const code = promoCode ? promo(catalog, promoCode) : undefined;
  let discountCents = 0;
  let freeShipping = false;
  let promoNote: string | undefined;
  if (code?.active) {
    if (subtotalCents < code.minSubtotalCents) {
      promoNote = `${code.code} needs a subtotal of ${money(code.minSubtotalCents)} or more.`;
    } else if (code.kind === "percent") {
      discountCents = Math.round((subtotalCents * code.value) / 100);
    } else if (code.kind === "fixed") {
      discountCents = Math.min(code.value, subtotalCents);
    } else {
      freeShipping = true;
    }
  }
  let shippingCents: number | null = null;
  if (shippingId) {
    const method = catalog.shipping.find((s) => s.id === shippingId);
    if (!method) throw new Error(`unknown shipping method: ${shippingId}`);
    shippingCents = freeShipping && method.id === "standard" ? 0 : method.priceCents;
  }
  return {
    subtotalCents,
    discountCents,
    shippingCents,
    totalCents: subtotalCents - discountCents + (shippingCents ?? 0),
    ...(promoNote ? { promoNote } : {}),
  };
}
