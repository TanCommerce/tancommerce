import { expect, it } from "vite-plus/test";
import { refundedDownloadVariants } from "../src/download-refund-policy.ts";

const orderId = "checkout-" + "a".repeat(64);
const entry = {
  requestId: "11111111-1111-4111-8111-111111111111",
  digest: "a".repeat(64),
  actor: "staff",
  amount: 100,
  currency: "USD",
  method: "manual",
  status: "recorded",
  externalReference: "refund",
  createdAt: 1000,
  components: {
    items: [{ variantId: "a", quantity: 1, amount: 100, taxAmount: 0, taxes: [] }],
    fees: [],
  },
};
const order = {
  status: "partially_refunded",
  paymentStatus: "partially_refunded",
  amount: 300,
  refundedAmount: 100,
  currency: "USD",
  items: [
    { variantId: "a", quantity: 1 },
    { variantId: "b", quantity: 1 },
  ],
  refundLedger: { orderId, entries: [entry] },
};

it("identifies affected variants only from a complete confirmed ledger", () => {
  expect(refundedDownloadVariants(order, orderId)).toEqual(new Set(["a"]));
  expect(refundedDownloadVariants(order, "another-order")).toBeNull();
  for (const changed of [
    { ...order, refundedAmount: 99 },
    { ...order, currency: "EUR" },
    { ...order, refundLedger: { orderId, entries: [entry, entry] } },
    { ...order, refundLedger: { orderId, entries: [{ ...entry, components: undefined }] } },
    {
      ...order,
      refundLedger: {
        orderId,
        entries: [{ ...entry, status: "provider_unknown", method: "stripe" }],
      },
    },
    {
      ...order,
      refundLedger: {
        orderId,
        entries: [
          {
            ...entry,
            components: {
              ...entry.components,
              items: [{ ...entry.components.items[0], quantity: 3 }],
            },
          },
        ],
      },
    },
    { ...order, refundLedger: { orderId, entries: [{ ...entry, amount: 99 }] } },
    { ...order, refundedAmount: 300 },
  ]) {
    expect(refundedDownloadVariants(changed, orderId)).toBeNull();
  }
});

it("permits attributed shipping-only refunds without marking a product", () => {
  const shipping = { amount: 100, taxAmount: 0, taxes: [] };
  const value = {
    ...order,
    refundLedger: {
      orderId,
      entries: [{ ...entry, components: { items: [], fees: [], shipping } }],
    },
  };
  expect(refundedDownloadVariants(value, orderId)).toEqual(new Set());
});

it("retains a variant with remaining purchased quantity", () => {
  const value = {
    ...order,
    items: [
      { variantId: "a", quantity: 2 },
      { variantId: "b", quantity: 1 },
    ],
  };
  expect(refundedDownloadVariants(value, orderId)).toEqual(new Set());
});

it("requires successful provider evidence for Stripe refunds", () => {
  const stripe = { ...entry, method: "stripe", providerStatus: "succeeded" };
  expect(
    refundedDownloadVariants({ ...order, refundLedger: { orderId, entries: [stripe] } }, orderId),
  ).toEqual(new Set(["a"]));
  expect(
    refundedDownloadVariants(
      {
        ...order,
        refundLedger: { orderId, entries: [{ ...stripe, providerStatus: "pending" }] },
      },
      orderId,
    ),
  ).toBeNull();
});
