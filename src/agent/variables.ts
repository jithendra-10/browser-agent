import type { Variables } from "../tasks/types.js";

/**
 * Values the runtime substitutes into actions. The model sees only `%name%` and the
 * description. Card defaults are Stripe's published test card; override them in .env.
 */
export function runVariables(email: string, env: NodeJS.ProcessEnv = process.env): Variables {
  return {
    email: { value: email, description: "the shopper's email address" },
    fullName: { value: "Ada Lovelace", description: "the shopper's full name" },
    street: { value: "12 Analytical Way", description: "the street address" },
    city: { value: "London", description: "the city" },
    postalCode: { value: "N1 9GU", description: "the postal code" },
    cardNumber: { value: env.STORE_TEST_CARD_NUMBER ?? "4242424242424242", description: "the payment card number" },
    cardExpiry: { value: env.STORE_TEST_CARD_EXPIRY ?? "12/34", description: "the card expiry date as MM/YY" },
    cardCvc: { value: env.STORE_TEST_CARD_CVC ?? "123", description: "the card security code" },
  };
}

/** Values that must never appear in prompts, traces or reports. */
export const SECRET_VARIABLES = ["cardNumber", "cardExpiry", "cardCvc"] as const;

export function pick(vars: Variables, names: string[] = []): Variables {
  const out: Variables = {};
  for (const n of names) {
    const v = vars[n];
    if (!v) throw new Error(`task uses unknown variable %${n}%`);
    out[n] = v;
  }
  return out;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Matches a secret value as a standalone token. The boundaries matter for short values:
 * a CVC of 123 must not match inside element ids like [0-123], token counts like 1123,
 * or prices like $123.00.
 */
export function secretPattern(value: string): RegExp {
  return new RegExp(`(?<![\\w$.-])${escapeRe(value)}(?![\\w\\].-])`, "g");
}

export function containsSecret(text: string, value: string): boolean {
  return secretPattern(value).test(text);
}

/** Replaces every secret value in a string with its placeholder. */
export function redact(text: string, vars: Variables): string {
  let out = text;
  for (const name of SECRET_VARIABLES) {
    const v = vars[name]?.value;
    if (v) out = out.replace(secretPattern(v), `%${name}%`);
  }
  return out;
}
