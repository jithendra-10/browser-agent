/**
 * Test-mode payments. No card data leaves the process and nothing is charged.
 * Card numbers follow Stripe's published test cards, so the same task suite can later
 * run against real Stripe test mode.
 */

export interface CardInput {
  number: string;
  expiry: string;
  cvc: string;
  name: string;
}

export type PaymentResult =
  | { ok: true; last4: string; brand: string }
  | { ok: false; error: string; field?: keyof CardInput };

const TEST_CARDS: Record<string, { brand: string; decline?: string }> = {
  "4242424242424242": { brand: "Visa" },
  "5555555555554444": { brand: "Mastercard" },
  "4000000000000002": { brand: "Visa", decline: "Your card was declined." },
  "4000000000009995": { brand: "Visa", decline: "Your card has insufficient funds." },
};

export function authorize(input: CardInput, now: Date = new Date()): PaymentResult {
  const number = input.number.replace(/[\s-]/g, "");
  if (!input.name.trim()) return { ok: false, error: "Enter the name on the card.", field: "name" };
  if (!/^\d{12,19}$/.test(number)) {
    return { ok: false, error: "Enter a valid card number.", field: "number" };
  }
  const m = /^(\d{2})\s*\/\s*(\d{2})$/.exec(input.expiry.trim());
  if (!m) return { ok: false, error: "Enter the expiry date as MM/YY.", field: "expiry" };
  const month = Number(m[1]);
  const year = 2000 + Number(m[2]);
  if (month < 1 || month > 12) return { ok: false, error: "Enter a valid expiry month.", field: "expiry" };
  // A card is valid through the last day of its expiry month.
  if (new Date(year, month, 1) <= now) return { ok: false, error: "Your card has expired.", field: "expiry" };
  if (!/^\d{3,4}$/.test(input.cvc.trim())) return { ok: false, error: "Enter a valid CVC.", field: "cvc" };

  const card = TEST_CARDS[number];
  if (!card) {
    return { ok: false, error: "This store is in test mode. Use a test card number.", field: "number" };
  }
  if (card.decline) return { ok: false, error: card.decline, field: "number" };
  return { ok: true, last4: number.slice(-4), brand: card.brand };
}
