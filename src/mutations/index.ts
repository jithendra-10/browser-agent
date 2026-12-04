import { DEFAULT_UI, type UiProfile } from "../store/ui.js";

/**
 * The mutation harness: site changes, each one UiProfile transform, so a mutated store is
 * reproducible exactly. Each says what changes and what it is expected to break, written
 * before it was measured; the mutations report shows what actually happened.
 */
export interface Mutation {
  id: string;
  /** What changes on the site. */
  change: string;
  /** What it should break, and why. */
  expect: string;
  apply(ui: UiProfile): UiProfile;
}

const prefixed = <T extends Record<string, string>>(o: T, prefix: string): T =>
  Object.fromEntries(
    Object.entries(o).map(([k, v]) => [
      k,
      v
        .split(" ")
        .map((c) => `${prefix}${c}`)
        .join(" "),
    ]),
  ) as T;

const layout = (ui: UiProfile, knobs: NonNullable<UiProfile["layout"]>): UiProfile => ({
  ...ui,
  layout: { ...ui.layout, ...knobs },
});

export const MUTATIONS: Mutation[] = [
  {
    id: "rename-ids-classes",
    change: "Every CSS class and element id gets a new name.",
    expect: "Nothing: cached selectors are positional XPaths and fingerprints ignore classes and ids.",
    apply: (ui) => ({ ...ui, cls: prefixed(ui.cls, "v2-"), ids: prefixed(ui.ids, "v2-") }),
  },
  {
    id: "rename-buttons",
    change:
      'Buttons and links get new wording: "Add to bag", "Basket", "Proceed to checkout", "Redeem", "Next: payment", "Review your order", "Complete purchase", "Go".',
    expect:
      "Each renamed control fails its fingerprint, so those steps go back to the model; the approval gate must still stop the renamed order button.",
    apply: (ui) => ({
      ...ui,
      labels: {
        ...ui.labels,
        addToCart: "Add to bag",
        cart: "Basket",
        checkout: "Proceed to checkout",
        applyPromo: "Redeem",
        continueToPayment: "Next: payment",
        continueToReview: "Review your order",
        placeOrder: "Complete purchase",
        search: "Go",
      },
    }),
  },
  {
    id: "wrap-layout",
    change: "Extra wrapper elements around the header's contents and every page's content.",
    expect: "Every cached XPath now points at nothing, so every step goes back to the model once.",
    apply: (ui) => layout(ui, { wrapContent: true }),
  },
  {
    id: "reorder-fields",
    change: "Shipping fields in the order name, city, street, postal code; payment fields with CVC before expiry.",
    expect:
      "A cached XPath now points at a different field. The fingerprint (the label) catches it; replaying without that check types data into the wrong fields.",
    apply: (ui) =>
      layout(ui, {
        shippingFieldOrder: ["name", "city", "address", "postalCode"],
        paymentFieldOrder: ["cardName", "cardNumber", "cardCvc", "cardExpiry"],
      }),
  },
  {
    // Added after the first measurement: in reorder-fields the store rejects the CVC typed into the
    // expiry field, so that run fails loudly and hides the address swap. This one has only the swap.
    id: "reorder-address-fields",
    change: "Shipping fields in the order name, city, street, postal code; payment unchanged.",
    expect:
      "Replaying without the fingerprint check types the street into the city field and the city into the street field. The store accepts both, so the order is placed with the wrong address and no error.",
    apply: (ui) => layout(ui, { shippingFieldOrder: ["name", "city", "address", "postalCode"] }),
  },
  {
    id: "inline-card-links",
    change: "Product names become inline links in narrow cards, so long names wrap onto two lines.",
    expect:
      "A click at the centre of a wrapped link lands on the heading around it and does nothing (docs/findings.md #1), for the model's choice and for a replay alike.",
    apply: (ui) => layout(ui, { inlineCardLinks: true }),
  },
  {
    id: "consent-banner",
    change: "A cookie dialog covers every page until the visitor picks an option.",
    expect:
      "Clicks land on the dialog's backdrop, and the content behind a modal dialog may be hidden from the accessibility tree.",
    apply: (ui) => layout(ui, { consentBanner: true }),
  },
  {
    id: "split-checkout",
    change: "Checkout asks for the email on a step of its own; the address comes on the next page.",
    expect:
      'The step "type the full name" finds no such field on the first page: a step list cannot follow a new flow.',
    apply: (ui) => layout(ui, { splitCheckout: true }),
  },
];

export function mutation(id: string): Mutation {
  const m = MUTATIONS.find((x) => x.id === id);
  if (!m) throw new Error(`unknown mutation: ${id} (known: ${MUTATIONS.map((x) => x.id).join(", ")})`);
  return m;
}

/** DEFAULT_UI with the given mutations applied in order. */
export function mutatedUi(ids: string[], base: UiProfile = DEFAULT_UI): UiProfile {
  return ids.reduce((ui, id) => ({ ...mutation(id).apply(ui), name: [ui.name, id].join("+") }), base);
}
