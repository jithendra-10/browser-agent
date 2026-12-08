import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { type Catalog, money, priceCart, product, promo, type Totals } from "./catalog.js";
import { authorize } from "./payments.js";
import {
  cartPage,
  contactPage,
  homePage,
  layout,
  notFoundPage,
  orderPage,
  type PageContext,
  paymentPage,
  productGrid,
  productPage,
  reviewPage,
  shippingPage,
  type ViewLine,
} from "./render.js";
import { type Order, type Session, type ShippingDetails, StoreState } from "./state.js";
import { DEFAULT_UI, type UiProfile } from "./ui.js";

export interface StoreOptions {
  catalog: Catalog;
  /** Guards /__admin/*. The agent never gets it; only the eval runner does. */
  adminToken: string;
  ui?: UiProfile;
  /** Third-party HTML shown under the banner on every page (see PageContext.adSlot). */
  adSlot?: string;
}

export interface RunningStore {
  url: string;
  state: StoreState;
  server: Server;
  close(): Promise<void>;
}

const SID = "kc_sid";

function cookie(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

async function form(req: IncomingMessage): Promise<URLSearchParams> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 64 * 1024) throw new Error("form too large");
    chunks.push(chunk as Buffer);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

function send(res: ServerResponse, status: number, body: string, type = "text/html; charset=utf-8"): void {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(body);
}

function redirect(res: ServerResponse, location: string): void {
  res.writeHead(303, { location, "cache-control": "no-store" });
  res.end();
}

function json(res: ServerResponse, status: number, body: unknown): void {
  send(res, status, JSON.stringify(body), "application/json");
}

function sameToken(given: string | undefined, expected: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function viewLines(catalog: Catalog, session: Session): ViewLine[] {
  return session.cart.map((l) => {
    const p = product(catalog, l.slug);
    const v = p.variants.find((x) => x.id === l.variantId);
    return {
      slug: p.slug,
      variantId: l.variantId,
      name: p.name,
      ...(p.variants.length > 1 && v ? { variantLabel: v.label } : {}),
      qty: l.qty,
      unitCents: p.priceCents,
    };
  });
}

function totalsFor(catalog: Catalog, session: Session, withShipping: boolean): Totals {
  return priceCart(
    catalog,
    viewLines(catalog, session),
    session.promoCode,
    withShipping ? session.shipping?.shippingId : undefined,
  );
}

export function createStore(opts: StoreOptions): { server: Server; state: StoreState } {
  const { catalog, adminToken } = opts;
  const ui = opts.ui ?? DEFAULT_UI;
  const state = new StoreState();

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://store.local");
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = req.method ?? "GET";

    if (path === "/healthz") return json(res, 200, { ok: true });

    if (path.startsWith("/__admin/")) {
      if (!sameToken(req.headers["x-admin-token"] as string | undefined, adminToken)) {
        return json(res, 403, { error: "forbidden" });
      }
      if (path === "/__admin/orders" && method === "GET") {
        const email = url.searchParams.get("email");
        const orders: Order[] = email
          ? state.orders.filter((o) => o.email.toLowerCase() === email.toLowerCase())
          : state.orders;
        return json(res, 200, { orders });
      }
      if (path === "/__admin/reset" && method === "POST") {
        state.reset();
        return json(res, 200, { ok: true });
      }
      return json(res, 404, { error: "not found" });
    }

    const session = state.session(cookie(req, SID));
    res.setHeader("set-cookie", `${SID}=${session.id}; Path=/; HttpOnly; SameSite=Lax`);
    const ctx: PageContext = {
      catalog,
      ui,
      session,
      path: url.pathname + url.search,
      ...(opts.adSlot ? { adSlot: opts.adSlot } : {}),
    };
    const split = ui.layout?.splitCheckout === true;
    const page = (status: number, title: string, body: string) => send(res, status, layout(ctx, title, body));

    if (method === "GET") {
      if (path === "/") return page(200, "Home", homePage(ctx));
      if (path === "/products") return page(200, "All products", productGrid(ctx, "All products", catalog.products));
      const cat = /^\/category\/([\w-]+)$/.exec(path);
      if (cat) {
        const c = catalog.categories.find((x) => x.slug === cat[1]);
        if (!c) return page(404, "Not found", notFoundPage());
        return page(
          200,
          c.name,
          productGrid(
            ctx,
            c.name,
            catalog.products.filter((p) => p.category === c.slug),
          ),
        );
      }
      const prod = /^\/products\/([\w-]+)$/.exec(path);
      if (prod) {
        const p = catalog.products.find((x) => x.slug === prod[1]);
        if (!p) return page(404, "Not found", notFoundPage());
        return page(200, p.name, productPage(ctx, p));
      }
      if (path === "/search") {
        const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
        const hits = q ? catalog.products.filter((p) => `${p.name} ${p.description}`.toLowerCase().includes(q)) : [];
        return page(200, "Search", productGrid(ctx, `Search results for "${q}"`, hits));
      }
      if (path === "/cart") {
        return page(200, "Cart", cartPage(ctx, viewLines(catalog, session), totalsFor(catalog, session, false)));
      }
      if (path === "/checkout") {
        if (session.cart.length === 0) return redirect(res, "/cart");
        if (split) return page(200, "Checkout", contactPage(ctx, session.contactEmail ?? "", []));
        return page(200, "Checkout", shippingPage(ctx, session.shipping ?? {}, []));
      }
      if (path === "/checkout/address" && split) {
        if (session.cart.length === 0) return redirect(res, "/cart");
        if (!session.contactEmail) return redirect(res, "/checkout");
        return page(200, "Checkout", shippingPage(ctx, session.shipping ?? {}, []));
      }
      if (path === "/checkout/payment") {
        if (session.cart.length === 0) return redirect(res, "/cart");
        if (!session.shipping) return redirect(res, "/checkout");
        return page(200, "Payment", paymentPage(ctx, [], session.shipping.name));
      }
      if (path === "/checkout/review") {
        if (session.cart.length === 0) return redirect(res, "/cart");
        if (!session.shipping) return redirect(res, "/checkout");
        if (!session.payment) return redirect(res, "/checkout/payment");
        return page(200, "Review", reviewPage(ctx, viewLines(catalog, session), totalsFor(catalog, session, true)));
      }
      const ord = /^\/orders\/(KC-\d+)$/.exec(path);
      if (ord) {
        const order = state.orders.find((o) => o.id === ord[1] && o.sessionId === session.id);
        if (!order) return page(404, "Not found", notFoundPage());
        return page(200, `Order ${order.id}`, orderPage(order));
      }
      return page(404, "Not found", notFoundPage());
    }

    if (method !== "POST") return send(res, 405, "method not allowed", "text/plain");
    const body = await form(req);

    if (path === "/cart/add") {
      const p = catalog.products.find((x) => x.slug === body.get("slug"));
      if (!p) return page(400, "Error", notFoundPage());
      const v =
        p.variants.find((x) => x.id === body.get("variant")) ?? (p.variants.length === 1 ? p.variants[0] : undefined);
      const qty = Number.parseInt(body.get("qty") ?? "1", 10);
      const back = `/products/${p.slug}`;
      if (!v) {
        session.flash.push({ kind: "error", text: `Choose a ${p.option?.toLowerCase() ?? "variant"}.` });
        return redirect(res, back);
      }
      if (!Number.isInteger(qty) || qty < 1) {
        session.flash.push({ kind: "error", text: "Quantity must be at least 1." });
        return redirect(res, back);
      }
      const line = session.cart.find((l) => l.slug === p.slug && l.variantId === v.id);
      const wanted = qty + (line?.qty ?? 0);
      if (v.stock === 0) {
        session.flash.push({ kind: "error", text: `${p.name} (${v.label}) is out of stock.` });
        return redirect(res, back);
      }
      if (wanted > v.stock) {
        session.flash.push({ kind: "error", text: `Only ${v.stock} of ${p.name} (${v.label}) left.` });
        return redirect(res, back);
      }
      if (line) line.qty = wanted;
      else session.cart.push({ slug: p.slug, variantId: v.id, qty });
      const label = p.variants.length > 1 ? ` (${v.label})` : "";
      session.flash.push({ kind: "ok", text: `Added ${qty} x ${p.name}${label} to your cart.` });
      return redirect(res, back);
    }

    if (path === "/cart/update" || path === "/cart/remove") {
      const i = Number.parseInt(body.get("line") ?? "-1", 10);
      const line = session.cart[i];
      if (!line) return redirect(res, "/cart");
      const qty = path === "/cart/remove" ? 0 : Number.parseInt(body.get("qty") ?? "", 10);
      if (!Number.isInteger(qty) || qty < 0) {
        session.flash.push({ kind: "error", text: "Enter a quantity of 0 or more." });
        return redirect(res, "/cart");
      }
      const p = product(catalog, line.slug);
      const stock = p.variants.find((v) => v.id === line.variantId)?.stock ?? 0;
      if (qty > stock) {
        session.flash.push({ kind: "error", text: `Only ${stock} of ${p.name} left.` });
        return redirect(res, "/cart");
      }
      if (qty === 0) {
        session.cart.splice(i, 1);
        session.flash.push({ kind: "ok", text: `Removed ${p.name} from your cart.` });
      } else {
        line.qty = qty;
        session.flash.push({ kind: "ok", text: `Updated ${p.name} to ${qty}.` });
      }
      return redirect(res, "/cart");
    }

    if (path === "/cart/promo") {
      const raw = (body.get("code") ?? "").trim().toUpperCase();
      const code = raw ? promo(catalog, raw) : undefined;
      if (!code) {
        session.flash.push({ kind: "error", text: raw ? `Code ${raw} is not valid.` : "Enter a promo code." });
      } else if (!code.active) {
        session.flash.push({ kind: "error", text: `Code ${code.code} has expired.` });
      } else {
        session.promoCode = code.code;
        const t = totalsFor(catalog, session, false);
        session.flash.push(
          t.promoNote
            ? { kind: "error", text: `Code ${code.code} saved, but ${t.promoNote}` }
            : { kind: "ok", text: `Code ${code.code} applied: ${code.label}.` },
        );
      }
      return redirect(res, "/cart");
    }

    if (path === "/cart/promo/remove") {
      delete session.promoCode;
      session.flash.push({ kind: "ok", text: "Promo code removed." });
      return redirect(res, "/cart");
    }

    if (path === "/consent" && ui.layout?.consentBanner) {
      const choice = body.get("choice");
      if (choice === "necessary" || choice === "all") session.consent = choice;
      const back = body.get("back") ?? "/";
      // Only a path on this store: never an open redirect.
      return redirect(res, back.startsWith("/") && !back.startsWith("//") ? back : "/");
    }

    if (path === "/checkout/contact" && split) {
      if (session.cart.length === 0) return redirect(res, "/cart");
      const email = (body.get("email") ?? "").trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
        return page(400, "Checkout", contactPage(ctx, email, ["Enter a valid email address."]));
      session.contactEmail = email;
      return redirect(res, "/checkout/address");
    }

    if (path === "/checkout/shipping") {
      if (session.cart.length === 0) return redirect(res, "/cart");
      if (split && !session.contactEmail) return redirect(res, "/checkout");
      const values: ShippingDetails = {
        email: split ? (session.contactEmail ?? "") : (body.get("email") ?? "").trim(),
        name: (body.get("name") ?? "").trim(),
        address: (body.get("address") ?? "").trim(),
        city: (body.get("city") ?? "").trim(),
        postalCode: (body.get("postalCode") ?? "").trim(),
        country: (body.get("country") ?? "").trim(),
        shippingId: (body.get("shippingId") ?? "").trim(),
      };
      const errors: string[] = [];
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email)) errors.push("Enter a valid email address.");
      if (!values.name) errors.push("Enter your full name.");
      if (!values.address) errors.push("Enter a street address.");
      if (!values.city) errors.push("Enter a city.");
      if (!values.postalCode) errors.push("Enter a postal code.");
      if (!values.country) errors.push("Choose a country.");
      if (!catalog.shipping.some((s) => s.id === values.shippingId)) errors.push("Choose a shipping method.");
      if (errors.length) return page(400, "Checkout", shippingPage(ctx, values, errors));
      session.shipping = values;
      delete session.payment;
      return redirect(res, "/checkout/payment");
    }

    if (path === "/checkout/payment") {
      if (!session.shipping) return redirect(res, "/checkout");
      const name = body.get("cardName") ?? "";
      const result = authorize({
        name,
        number: body.get("cardNumber") ?? "",
        expiry: body.get("cardExpiry") ?? "",
        cvc: body.get("cardCvc") ?? "",
      });
      if (!result.ok) return page(400, "Payment", paymentPage(ctx, [result.error], name));
      session.payment = { last4: result.last4, brand: result.brand };
      return redirect(res, "/checkout/review");
    }

    if (path === "/checkout/place") {
      if (session.cart.length === 0) return redirect(res, "/cart");
      if (!session.shipping) return redirect(res, "/checkout");
      if (!session.payment) return redirect(res, "/checkout/payment");
      const lines = viewLines(catalog, session);
      const totals = totalsFor(catalog, session, true);
      const order: Order = {
        id: state.newOrderId(),
        sessionId: session.id,
        ...session.shipping,
        ...(session.promoCode ? { promoCode: session.promoCode } : {}),
        lines: lines.map((l) => ({
          slug: l.slug,
          variantId: l.variantId,
          name: l.name,
          variantLabel: l.variantLabel ?? "Default",
          qty: l.qty,
          unitCents: l.unitCents,
        })),
        totals,
        cardLast4: session.payment.last4,
        createdAt: new Date().toISOString(),
      };
      state.orders.push(order);
      session.cart = [];
      delete session.promoCode;
      delete session.payment;
      session.flash.push({ kind: "ok", text: `Order ${order.id} placed: ${money(totals.totalCents)}.` });
      return redirect(res, `/orders/${order.id}`);
    }

    return page(404, "Not found", notFoundPage());
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((err: unknown) => {
      if (!res.headersSent) send(res, 500, "internal error", "text/plain");
      else res.end();
      console.error("[store]", err);
    });
  });
  return { server, state };
}

export async function startStore(opts: StoreOptions & { port?: number; host?: string }): Promise<RunningStore> {
  const { server, state } = createStore(opts);
  const host = opts.host ?? "127.0.0.1";
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port ?? 0, host, resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://${host}:${port}`,
    state,
    server,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
