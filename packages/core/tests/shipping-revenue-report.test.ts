import { expect, it } from "vite-plus/test";
import { orderRefundLedgerSchema } from "../src/order-refund-ops.ts";
import { buildShippingRevenueReport } from "../src/shipping-revenue-report.ts";
import type { ShippingRevenueReportOrder } from "../src/shipping-revenue-report.ts";

type TestShippingRevenueReportOrder = Omit<
  ShippingRevenueReportOrder,
  "pricingSnapshot" | "refundLedger"
> & {
  pricingSnapshot: unknown;
  refundLedger: unknown;
};

function shippingOrder(
  orderId: string,
  currency = "USD",
  shippingAmount = 1000,
): TestShippingRevenueReportOrder {
  return {
    orderId,
    placedAt: "2026-12-22T01:00:00.000Z",
    status: "processing",
    paymentStatus: "paid",
    currency,
    refundedAmount: 0,
    pricingSnapshot: {
      currency,
      adjustments: { shipping: shippingAmount },
    },
    refundLedger: { orderId, entries: [] },
  };
}

function recordedShippingRefund(
  orderId: string,
  amount: number,
  taxAmount: number,
): ReturnType<typeof orderRefundLedgerSchema.parse> {
  return orderRefundLedgerSchema.parse({
    orderId,
    entries: [
      {
        requestId: "9f0fc7ec-9e46-493f-a852-fdb600c7f3bf",
        digest: "a".repeat(64),
        actor: "staff-1",
        amount,
        currency: "USD",
        components: {
          items: [],
          shipping: {
            amount,
            taxAmount,
            taxes: taxAmount ? [{ rateId: "standard", amount: taxAmount }] : [],
          },
          fees: [],
        },
        externalReference: "refund-1",
        status: "recorded",
        createdAt: 1_798_000_000_000,
      },
    ],
  });
}

const reportRange = {
  startDate: "2026-12-21",
  endDate: "2026-12-21",
  timeZone: "America/Los_Angeles",
};

it("reconciles saved pre-tax shipping charges and recorded shipping refunds by currency", () => {
  const usd = shippingOrder("order-usd");
  usd.refundedAmount = 550;
  usd.pricingSnapshot = {
    currency: "USD",
    adjustments: {
      shipping: 1000,
      taxBreakdown: {
        shipping: {
          amount: 1000,
          netAmount: 1000,
          taxes: [{ rateId: "standard", amount: 100 }],
          taxAmount: 100,
          grossAmount: 1100,
        },
      },
    },
  };
  usd.refundLedger = recordedShippingRefund("order-usd", 550, 50);
  const eur = shippingOrder("order-eur", "EUR", 250);
  eur.status = "fulfilled";

  const report = buildShippingRevenueReport({
    ...reportRange,
    orders: [
      usd,
      eur,
      { ...shippingOrder("failed", "USD", 900), status: "cancelled", paymentStatus: "failed" },
    ],
  });

  expect(report).toMatchObject({
    dateBasis: "order_placement",
    refundsDateBasis: "original_order_placement",
    ordersIncluded: 2,
    complete: true,
    byCurrency: [
      {
        currency: "EUR",
        shippingAmount: 250,
        recordedShippingRefundAmount: 0,
        netShippingAmount: 250,
      },
      {
        currency: "USD",
        shippingAmount: 1000,
        recordedShippingRefundAmount: 500,
        netShippingAmount: 500,
      },
    ],
  });
});

it("marks missing shipping snapshots and amount-only refunds incomplete without guessing", () => {
  const missingSnapshot = shippingOrder("missing-snapshot");
  missingSnapshot.pricingSnapshot = undefined;
  const amountOnlyRefund = shippingOrder("amount-only-refund");
  amountOnlyRefund.refundedAmount = 200;
  amountOnlyRefund.refundLedger = {
    orderId: "amount-only-refund",
    entries: [
      {
        requestId: "a6e8012b-668b-47dd-a2b7-28bd8d5c77ec",
        digest: "b".repeat(64),
        actor: "staff-2",
        amount: 200,
        currency: "USD",
        externalReference: "refund-2",
        status: "recorded",
        createdAt: 1_798_000_000_001,
      },
    ],
  };

  expect(
    buildShippingRevenueReport({ ...reportRange, orders: [missingSnapshot, amountOnlyRefund] }),
  ).toMatchObject({
    ordersIncluded: 2,
    ordersMissingShippingSnapshot: 1,
    ordersMissingRefundAllocation: 1,
    complete: false,
    byCurrency: [{ currency: "USD", shippingAmount: 1000, recordedShippingRefundAmount: 0 }],
  });
});

it("marks unresolved shipping refunds incomplete but ignores an unresolved item-only refund", () => {
  const unknownShipping = shippingOrder("unknown-shipping");
  unknownShipping.refundLedger = {
    orderId: "unknown-shipping",
    entries: [
      {
        requestId: "968c8389-58ed-47be-ae4c-e5b5075e953e",
        digest: "c".repeat(64),
        actor: "staff-1",
        amount: 300,
        currency: "USD",
        method: "stripe",
        components: {
          items: [],
          shipping: { amount: 300, taxAmount: 0, taxes: [] },
          fees: [],
        },
        status: "provider_unknown",
        providerStatus: "requires_action",
        createdAt: 1_798_000_000_002,
      },
    ],
  };
  const pendingItemOnly = shippingOrder("pending-item-only");
  pendingItemOnly.refundLedger = {
    orderId: "pending-item-only",
    entries: [
      {
        requestId: "eb5e4962-816d-496d-b3fb-4763bed5cb9c",
        digest: "d".repeat(64),
        actor: "staff-1",
        amount: 100,
        currency: "USD",
        method: "stripe",
        components: {
          items: [{ variantId: "product-1", quantity: 1, amount: 100, taxAmount: 0, taxes: [] }],
          fees: [],
        },
        status: "provider_pending",
        providerStatus: "pending",
        createdAt: 1_798_000_000_003,
      },
    ],
  };

  const incomplete = buildShippingRevenueReport({ ...reportRange, orders: [unknownShipping] });
  expect(incomplete).toMatchObject({
    ordersMissingRefundAllocation: 1,
    complete: false,
    byCurrency: [{ currency: "USD", recordedShippingRefundAmount: 0 }],
  });
  expect(buildShippingRevenueReport({ ...reportRange, orders: [pendingItemOnly] })).toMatchObject({
    ordersMissingRefundAllocation: 0,
    complete: true,
  });
});

it("rejects inconsistent tax, refund, duplicate-order, and overflow data", () => {
  const invalidTax = shippingOrder("invalid-tax");
  invalidTax.pricingSnapshot = {
    currency: "USD",
    adjustments: {
      shipping: 1000,
      taxBreakdown: {
        shipping: {
          amount: 1000,
          netAmount: 1000,
          taxes: [{ rateId: "standard", amount: 100 }],
          taxAmount: 100,
          grossAmount: 1099,
        },
      },
    },
  };
  expect(() => buildShippingRevenueReport({ ...reportRange, orders: [invalidTax] })).toThrow(
    "tax snapshot is inconsistent",
  );

  const overRefunded = shippingOrder("over-refunded", "USD", 100);
  overRefunded.refundedAmount = 200;
  overRefunded.refundLedger = recordedShippingRefund("over-refunded", 200, 0);
  expect(() => buildShippingRevenueReport({ ...reportRange, orders: [overRefunded] })).toThrow(
    "refunds exceed the saved order shipping charge",
  );

  expect(() =>
    buildShippingRevenueReport({
      ...reportRange,
      orders: [shippingOrder("duplicate"), shippingOrder("duplicate")],
    }),
  ).toThrow("duplicate order");

  expect(() =>
    buildShippingRevenueReport({
      ...reportRange,
      orders: [
        shippingOrder("overflow-a", "USD", Number.MAX_SAFE_INTEGER),
        shippingOrder("overflow-b", "USD", 1),
      ],
    }),
  ).toThrow("exceeds supported bounds");
});
