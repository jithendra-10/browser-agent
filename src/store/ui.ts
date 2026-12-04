/**
 * The store's UI vocabulary: visible labels, CSS classes and element ids.
 * Templates never hard-code these. The M3 mutation harness swaps in a different profile
 * (renamed classes, ids and buttons) without touching the templates, so a "site change"
 * is one object and can be reproduced exactly.
 */
export interface UiProfile {
  name: string;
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
