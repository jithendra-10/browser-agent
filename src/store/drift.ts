import type { Catalog } from "./catalog.js";

/**
 * The same store a week later: new prices and stock, same pages. This is the case a
 * monitor exists for. Every cached action should still replay (nothing moved), and no
 * cached answer may be served (every price and several stock levels changed), so the
 * task checkers, which use this catalog, catch any stale data.
 *
 * Changes are fixed, not random, so runs compare. Variants the tasks buy (Slate mug set,
 * size L apron, the scale) stay in stock.
 */
const STOCK_CHANGES: Record<string, Record<string, number>> = {
  "gooseneck-kettle": { copper: 2, "matte-black": 5 },
  "electric-kettle": { black: 1 },
  "ceramic-dripper": { sage: 0, "matte-black": 6 },
  "linen-apron": { m: 3, xl: 0 },
  "paper-filters": { "size-4": 12 },
};

export const PRICE_DRIFT_CENTS = 100;

export function driftCatalog(seed: Catalog): Catalog {
  const c = structuredClone(seed);
  for (const p of c.products) {
    p.priceCents += PRICE_DRIFT_CENTS;
    if (p.compareAtCents !== undefined) p.compareAtCents += PRICE_DRIFT_CENTS;
    const changes = STOCK_CHANGES[p.slug] ?? {};
    for (const v of p.variants) {
      const next = changes[v.id];
      if (next !== undefined) v.stock = next;
    }
  }
  return c;
}

export const SITES = ["seed", "drift"] as const;
export type SiteName = (typeof SITES)[number];

export function siteCatalog(seed: Catalog, site: SiteName): Catalog {
  return site === "drift" ? driftCatalog(seed) : seed;
}
