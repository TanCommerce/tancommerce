import { expect, it } from "vite-plus/test";
import {
  readOrderRefundComponentOptions,
  resolveOrderRefundComponents,
} from "../src/order-refund-components.ts";

const quote = {
  currency: "USD",
  payableAmount: 2937,
  subtotal: 2500,
  items: [
    { variantId: "taxed-product", quantity: 2, lineSubtotal: 2000 },
    { variantId: "zero-rate-product", quantity: 1, lineSubtotal: 500 },
  ],
  adjustments: {
    shipping: 300,
    discount: 0,
    tax: 219,
    taxBreakdown: {
      priceBasis: "inclusive" as const,
      lines: [
        {
          variantId: "taxed-product",
          taxClass: "standard",
          amount: 2000,
          netAmount: 1818,
          taxes: [{ rateId: 1, amount: 182 }],
          taxAmount: 182,
          grossAmount: 2000,
        },
        {
          variantId: "zero-rate-product",
          taxClass: "standard",
          amount: 500,
          netAmount: 500,
          taxes: [{ rateId: 2, amount: 0 }],
          taxAmount: 0,
          grossAmount: 500,
        },
      ],
      shipping: {
        taxClass: "standard",
        amount: 300,
        netAmount: 300,
        taxes: [{ rateId: 1, amount: 27 }],
        taxAmount: 27,
        grossAmount: 327,
      },
      taxAmount: 219,
    },
    fees: [
      {
        id: "service-fee",
        name: "Service fee",
        amount: 100,
        taxable: true,
        taxClass: "standard",
        taxes: [{ rateId: 1, amount: 10 }],
        taxAmount: 10,
        grossAmount: 110,
      },
    ],
  },
};
const orderItems = [
  { variantId: "taxed-product", quantity: 2, unitAmount: 1000 },
  { variantId: "zero-rate-product", quantity: 1, unitAmount: 500 },
];

it("allocates selected item, shipping and fee totals from the saved checkout tax breakdown", () => {
  const components = resolveOrderRefundComponents({
    selection: {
      items: [{ variantId: "zero-rate-product" }],
      shipping: false,
      fees: ["service-fee"],
    },
    quote,
    orderItems,
    orderAmount: 2937,
    currency: "USD",
    amount: 610,
    entries: [],
  });

  expect(components).toEqual({
    items: [
      {
        variantId: "zero-rate-product",
        quantity: 1,
        amount: 500,
        taxAmount: 0,
        taxes: [{ rateId: 2, amount: 0 }],
      },
    ],
    fees: [{ id: "service-fee", amount: 110, taxAmount: 10, taxes: [{ rateId: 1, amount: 10 }] }],
  });

  expect(
    readOrderRefundComponentOptions({
      quote,
      orderItems,
      orderAmount: 2937,
      currency: "USD",
      entries: [{ amount: 610, status: "recorded", components }],
    }),
  ).toEqual({
    required: true,
    items: [{ variantId: "taxed-product", quantity: 2, amount: 2000, taxAmount: 182 }],
    shipping: { amount: 327, taxAmount: 27 },
    fees: [],
  });
});

it("rejects a component amount that differs from the saved order snapshot", () => {
  expect(() =>
    resolveOrderRefundComponents({
      selection: {
        items: [{ variantId: "taxed-product" }],
        shipping: true,
        fees: [],
      },
      quote,
      orderItems,
      orderAmount: 2937,
      currency: "USD",
      amount: 2299,
      entries: [],
    }),
  ).toThrow("Refund amount must equal the selected order components.");
});

it("does not expose component selection after an amount-only refund", () => {
  expect(
    readOrderRefundComponentOptions({
      quote,
      orderItems,
      orderAmount: 2910,
      currency: "USD",
      entries: [{ amount: 100, status: "recorded" }],
    }),
  ).toBeNull();
});

it("fails closed when an aggregate tax total has no saved component breakdown", () => {
  const unsupportedQuote = {
    currency: "USD",
    payableAmount: 2937,
    items: quote.items,
    adjustments: { shipping: 300, discount: 0, tax: 219 },
  };
  expect(
    readOrderRefundComponentOptions({
      quote: unsupportedQuote,
      orderItems,
      orderAmount: 2937,
      currency: "USD",
      entries: [],
    }),
  ).toBeNull();
});

it("fails closed when saved shipping tax inputs do not match the selected shipping amount", () => {
  const malformedQuote = {
    ...quote,
    adjustments: {
      ...quote.adjustments,
      taxBreakdown: {
        ...quote.adjustments.taxBreakdown,
        shipping: { ...quote.adjustments.taxBreakdown.shipping, amount: 299 },
      },
    },
  };

  expect(
    readOrderRefundComponentOptions({
      quote: malformedQuote,
      orderItems,
      orderAmount: 2937,
      currency: "USD",
      entries: [],
    }),
  ).toBeNull();
});

it("rejects a second refund of a component already allocated in the ledger", () => {
  const firstRefund = resolveOrderRefundComponents({
    selection: { items: [{ variantId: "zero-rate-product" }], shipping: false, fees: [] },
    quote,
    orderItems,
    orderAmount: 2937,
    currency: "USD",
    amount: 500,
    entries: [],
  });

  expect(() =>
    resolveOrderRefundComponents({
      selection: { items: [{ variantId: "zero-rate-product" }], shipping: false, fees: [] },
      quote,
      orderItems,
      orderAmount: 2937,
      currency: "USD",
      amount: 500,
      entries: [{ amount: 500, status: "recorded", components: firstRefund }],
    }),
  ).toThrow("A selected order item is no longer refundable.");
});
