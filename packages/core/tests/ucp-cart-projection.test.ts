import { expect, it } from "vite-plus/test";
import { getCheckoutQuote } from "../src/checkout-quote.ts";
import { origin, owner, setItem } from "./checkout-fixture.ts";
import { projectUcpCart } from "../src/ucp-cart-projection.ts";
import type { CheckoutQuote } from "../src/types.ts";

const quote: CheckoutQuote = {
  version: "revision",
  currency: "USD",
  items: [
    {
      variantId: "variant",
      productId: "product",
      quantity: 2,
      unitAmount: 1000,
      lineSubtotal: 2000,
      currency: "USD",
    },
  ],
  subtotal: 2000,
  payableAmount: 2250,
  adjustments: { discount: 100, shipping: 200, tax: 150 },
  shippingRequired: true,
  priceChanges: [],
};
const input = { id: "opaque-cart", quote, titles: { variant: "Mug" } };

it("projects server-derived prices and reconciles the UCP totals", () => {
  expect(projectUcpCart(input)).toEqual({
    status: "projected",
    cart: {
      ucp: { version: "2026-04-08", status: "success" },
      id: "opaque-cart",
      currency: "USD",
      line_items: [
        {
          id: "variant",
          item: { id: "variant", title: "Mug", price: 1000 },
          quantity: 2,
          totals: [
            { type: "subtotal", amount: 2000 },
            { type: "total", amount: 2000 },
          ],
        },
      ],
      totals: [
        { type: "subtotal", amount: 2000 },
        { type: "discount", amount: -100 },
        { type: "fulfillment", amount: 200 },
        { type: "tax", amount: 150 },
        { type: "total", amount: 2250 },
      ],
    },
  });
});

it("rejects missing titles, inconsistent amounts, duplicate lines and inclusive tax", () => {
  expect(projectUcpCart({ ...input, titles: {} })).toEqual({ status: "unsupported_quote" });
  expect(projectUcpCart({ ...input, quote: { ...quote, payableAmount: 1 } })).toEqual({
    status: "unsupported_quote",
  });
  expect(
    projectUcpCart({ ...input, quote: { ...quote, items: [...quote.items, ...quote.items] } }),
  ).toEqual({ status: "unsupported_quote" });
  expect(
    projectUcpCart({
      ...input,
      quote: {
        ...quote,
        adjustments: {
          ...quote.adjustments,
          taxBreakdown: {
            priceBasis: "inclusive",
            lines: [],
            shipping: {
              taxClass: null,
              amount: 0,
              netAmount: 0,
              taxes: [],
              taxAmount: 0,
              grossAmount: 0,
            },
            taxAmount: 0,
          },
        },
      },
    }),
  ).toEqual({ status: "unsupported_quote" });
});

it("projects a freshly priced owner cart from CMS storage", async () => {
  await setItem(owner, "sand", 2);
  const current = await getCheckoutQuote("tancommerce", "shopper:first", {
    request: new Request(origin),
  });
  const result = projectUcpCart({
    id: "opaque-owner-bound-id",
    quote: current,
    titles: { sand: "Sand" },
  });
  expect(result).toMatchObject({
    status: "projected",
    cart: {
      id: "opaque-owner-bound-id",
      currency: "USD",
      line_items: [{ item: { id: "sand", price: 2300 }, quantity: 2 }],
      totals: [
        { type: "subtotal", amount: 4600 },
        { type: "total", amount: 4600 },
      ],
    },
  });
}, 30_000);
