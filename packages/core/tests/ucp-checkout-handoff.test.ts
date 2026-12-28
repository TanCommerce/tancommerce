import { expect, it } from "vite-plus/test";
import { projectUcpCheckoutHandoff } from "../src/ucp-checkout-handoff.ts";
import type { CheckoutQuote } from "../src/types.ts";

const quote: CheckoutQuote = {
  version: "v1",
  currency: "USD",
  items: [
    {
      variantId: "variant",
      productId: "product",
      quantity: 1,
      unitAmount: 1000,
      lineSubtotal: 1000,
      currency: "USD",
    },
  ],
  subtotal: 1000,
  payableAmount: 1000,
  adjustments: { shipping: 0, discount: 0, tax: 0 },
  shippingRequired: false,
  priceChanges: [],
};
const input = {
  id: "private-checkout-id",
  quote,
  titles: { variant: "Mug" },
  storeOrigin: "https://shop.example",
  continueUrl: "https://shop.example/checkout?token=opaque",
  links: [
    { type: "privacy_policy" as const, url: "https://shop.example/privacy" },
    { type: "terms_of_service" as const, url: "https://shop.example/terms" },
  ],
};

it("projects a store-only buyer review handoff without payment handlers", () => {
  expect(projectUcpCheckoutHandoff(input)).toMatchObject({
    status: "projected",
    checkout: {
      id: input.id,
      status: "requires_escalation",
      continue_url: input.continueUrl,
      ucp: { payment_handlers: {} },
      messages: [{ severity: "requires_buyer_review" }],
      totals: [
        { type: "subtotal", amount: 1000 },
        { type: "total", amount: 1000 },
      ],
    },
  });
});

it("rejects cross-origin, insecure or credential-bearing handoffs and incomplete legal links", () => {
  for (const continueUrl of [
    "https://evil.example/checkout",
    "http://shop.example/checkout",
    "https://user@shop.example/checkout",
    "https://shop.example/checkout#token",
  ]) {
    expect(projectUcpCheckoutHandoff({ ...input, continueUrl })).toEqual({
      status: "unsupported_handoff",
    });
  }
  expect(projectUcpCheckoutHandoff({ ...input, links: [] })).toEqual({
    status: "unsupported_handoff",
  });
  expect(projectUcpCheckoutHandoff({ ...input, titles: {} })).toEqual({
    status: "unsupported_handoff",
  });
});
