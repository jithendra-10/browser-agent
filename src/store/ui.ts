/**
 * The store's UI: visible labels, CSS classes, element ids, and a few layout knobs.
 * Templates never hard-code these. The mutation harness (src/mutations/) swaps in a
 * different profile without touching the templates, so a "site change" is one object
 * and can be reproduced exactly.
 */
export interface UiProfile {
  name: string;
  /** Structural changes. DEFAULT_UI sets none of them. */
  layout?: LayoutKnobs;
  labels: {
    addToCart: string;
    cart: string;
    checkout: string;
    applyPromo: string;
    removePromo: string;
    updateCart: string;
    removeLine: string;
    continueToPayment: string;
    continueToReview: string;
    placeOrder: string;
    search: string;
  };
  cls: {
    productCard: string;
    price: string;
    comparePrice: string;
    stock: string;
    primaryButton: string;
    secondaryButton: string;
    banner: string;
    flashOk: string;
    flashError: string;
  };
  ids: {
    addToCart: string;
    placeOrder: string;
    promoInput: string;
    cartTotal: string;
  };
}

export type ShippingField = "name" | "address" | "city" | "postalCode";
export type PaymentField = "cardName" | "cardNumber" | "cardExpiry" | "cardCvc";

export interface LayoutKnobs {
  /** Extra wrapper elements around the header's contents and the page content. */
  wrapContent?: boolean;
  /** Product-card titles as inline links in narrow cards, so long names wrap onto two lines. */
  inlineCardLinks?: boolean;
  /** Order of the shipping-address fields (default: name, address, city, postalCode). */
  shippingFieldOrder?: ShippingField[];
  /** Order of the payment fields (default: cardName, cardNumber, cardExpiry, cardCvc). */
  paymentFieldOrder?: PaymentField[];
  /** A cookie dialog over every page until the visitor chooses. */
  consentBanner?: boolean;
  /** Checkout asks for the email on a step of its own, before the address. */
  splitCheckout?: boolean;
}

export const DEFAULT_UI: UiProfile = {
  name: "default",
  labels: {
    addToCart: "Add to cart",
    cart: "Cart",
    checkout: "Checkout",
    applyPromo: "Apply",
    removePromo: "Remove code",
    updateCart: "Update",
    removeLine: "Remove",
    continueToPayment: "Continue to payment",
    continueToReview: "Continue to review",
    placeOrder: "Place order",
    search: "Search",
  },
  cls: {
    productCard: "product-card",
    price: "price",
    comparePrice: "compare-price",
    stock: "stock",
    primaryButton: "btn btn-primary",
    secondaryButton: "btn btn-secondary",
    banner: "promo-banner",
    flashOk: "flash flash-ok",
    flashError: "flash flash-error",
  },
  ids: {
    addToCart: "add-to-cart",
    placeOrder: "place-order",
    promoInput: "promo-code",
    cartTotal: "cart-total",
  },
};
