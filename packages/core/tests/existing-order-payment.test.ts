import { expect, it } from "vite-plus/test";
import { readExistingOrderPaymentTarget } from "../src/existing-order-payment.ts";

const orderId = `checkout-${"a".repeat(64)}`;
const attempt = {
  id: orderId,
  doc: {
    storeId: "shop",
    cartKey: "tancommerce:shop:shopper:first",
    customerEmail: "buyer@example.com",
    customerNote: "",
    expiresAt: Date.now() + 60_000,
    paymentStatus: "pending",
    reservationState: "consumed",
    quote: {
      version: "a".repeat(64),
      currency: "USD",
      subtotal: 2500,
      payableAmount: 2500,
      items: [{ variantId: "variant-1", productId: "product-1", quantity: 1 }],
    },
    published: false,
  },
};
const order = {
  id: orderId,
  doc: {
    checkoutAttemptId: orderId,
    offlineStoreKey: "shop",
    offlinePayment: {
      method: "bank_transfer",
      title: "Bank transfer",
      description: "Transfer the total",
      instructions: "Use your order number.",
      bankAccounts: [{ accountName: "Store", accountNumber: "12345", bankName: "Fixture" }],
      settingsRevision: 1,
      dueAmount: 2500,
      currency: "USD",
    },
    amount: 2500,
    currency: "USD",
    pricingSnapshot: { currency: "USD", payableAmount: 2500 },
    customerEmail: "buyer@example.com",
    status: "on-hold",
    paymentStatus: "unpaid",
    fulfillmentStatus: "ready",
    published: false,
  },
};

it("uses the immutable existing order amount only when its unpaid state matches checkout evidence", () => {
  expect(readExistingOrderPaymentTarget("shop", order, attempt)).toEqual({
    amount: { amount: 2500, currency: "USD" },
    customerEmail: "buyer@example.com",
  });
});

it.each([
  ["foreign store", { doc: { ...order.doc, offlineStoreKey: "other" } }],
  ["cancelled", { doc: { ...order.doc, status: "cancelled" } }],
  ["paid", { doc: { ...order.doc, paymentStatus: "paid" } }],
  ["changed order amount", { doc: { ...order.doc, amount: 2600 } }],
  [
    "changed pricing total",
    { doc: { ...order.doc, pricingSnapshot: { currency: "USD", payableAmount: 2600 } } },
  ],
  [
    "changed checkout total",
    { attemptDoc: { ...attempt.doc, quote: { ...attempt.doc.quote, payableAmount: 2600 } } },
  ],
  [
    "expired checkout state",
    { attemptDoc: { ...attempt.doc, paymentStatus: "expired", reservationState: "released" } },
  ],
  [
    "started provider request",
    { attemptDoc: { ...attempt.doc, providerAttempt: { state: "unknown" } } },
  ],
] as const)("rejects %s without returning a payment amount", (_label, mutation) => {
  const candidateOrder = "doc" in mutation ? { ...order, ...mutation } : order;
  const candidateAttempt =
    "attemptDoc" in mutation
      ? { ...attempt, doc: mutation.attemptDoc }
      : mutation.doc
        ? { ...attempt, doc: mutation.doc }
        : attempt;
  expect(() => readExistingOrderPaymentTarget("shop", candidateOrder, candidateAttempt)).toThrow();
});
