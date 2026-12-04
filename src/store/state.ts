import { randomBytes } from "node:crypto";
import type { Totals } from "./catalog.js";

export interface CartLine {
  slug: string;
  variantId: string;
  qty: number;
}

export interface ShippingDetails {
  email: string;
  name: string;
  address: string;
  city: string;
  postalCode: string;
  country: string;
  shippingId: string;
}

export interface Session {
  id: string;
  cart: CartLine[];
  promoCode?: string;
  shipping?: ShippingDetails;
  payment?: { last4: string; brand: string };
  /** Cookie choice, when the store shows a consent dialog. */
  consent?: "necessary" | "all";
  /** Email from the contact step, when checkout asks for it on a step of its own. */
  contactEmail?: string;
  /** One-shot messages shown on the next page view. */
  flash: { kind: "ok" | "error"; text: string }[];
}

export interface OrderLine {
  slug: string;
  variantId: string;
  name: string;
  variantLabel: string;
  qty: number;
  unitCents: number;
}

export interface Order {
  id: string;
  sessionId: string;
  email: string;
  name: string;
  address: string;
  city: string;
  postalCode: string;
  country: string;
  shippingId: string;
  promoCode?: string;
  lines: OrderLine[];
  totals: Totals;
  cardLast4: string;
  createdAt: string;
}

/** In-memory state. Stock is read-only seed data, so concurrent eval runs cannot affect each other. */
export class StoreState {
  sessions = new Map<string, Session>();
  orders: Order[] = [];
  private nextOrder = 1001;

  session(id: string | undefined): Session {
    const existing = id ? this.sessions.get(id) : undefined;
    if (existing) return existing;
    const created: Session = { id: randomBytes(12).toString("hex"), cart: [], flash: [] };
    this.sessions.set(created.id, created);
    return created;
  }

  newOrderId(): string {
    return `KC-${this.nextOrder++}`;
  }

  reset(): void {
    this.sessions.clear();
    this.orders = [];
    this.nextOrder = 1001;
  }
}
