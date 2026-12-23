import { expect, it } from "vite-plus/test";
import { buildOrderTaxReport } from "../src/tax-report.ts";

const placedBeforeReport = "2026-01-31T23:00:00.000Z";
const refundDate = Date.parse("2026-02-02T12:00:00.000Z");

function savedTax() {
  return {
    adjustments: {
      tax: 450,
      taxBreakdown: {
        lines: [
          {
            taxes: [
              { rateId: "standard", amount: 300 },
              { rateId: "reduced", amount: 100 },
            ],
          },
        ],
        shipping: { taxes: [{ rateId: "standard", amount: 50 }] },
        taxAmount: 450,
      },
      fees: [{ taxes: [{ rateId: "reduced", amount: 0 }] }],
    },
  };
}

function allocatedManualRefund() {
  return {
    requestId: "11111111-1111-4111-8111-111111111111",
    digest: "a".repeat(64),
    actor: "staff-1",
    amount: 1750,
    currency: "USD",
    method: "manual",
    components: {
      items: [
        {
          variantId: "item-1",
          quantity: 1,
          amount: 1200,
          taxAmount: 220,
          taxes: [
            { rateId: "standard", amount: 200 },
            { rateId: "reduced", amount: 20 },
          ],
        },
      ],
      shipping: {
        amount: 400,
        taxAmount: 30,
        taxes: [{ rateId: "standard", amount: 30 }],
      },
      fees: [
        {
          id: "handling",
          amount: 150,
          taxAmount: 10,
          taxes: [{ rateId: "reduced", amount: 10 }],
        },
      ],
    },
    externalReference: "offline-refund-1",
    status: "recorded",
    createdAt: refundDate,
    refundedAt: refundDate,
  };
}

function fact(
  overrides: Partial<{
    orderId: string;
    placedAt: string;
    refundedAmount: number;
    pricingSnapshot: unknown;
    refundLedger: unknown;
    isMarketplace: boolean;
    marketplaceRefundedAmount: unknown;
    status: string;
  }> = {},
) {
  return {
    orderId: "order-1",
    placedAt: placedBeforeReport,
    currency: "USD",
    status: "refunded",
    refundedAmount: 1750,
    pricingSnapshot: savedTax(),
    refundLedger: {
      orderId: "order-1",
      entries: [allocatedManualRefund()],
    },
    ...overrides,
  };
}

it("subtracts allocated item, shipping and fee tax by rate on the refund date", () => {
  const result = buildOrderTaxReport({
    orders: [fact()],
    startDate: "2026-02-02",
    endDate: "2026-02-02",
    timeZone: "UTC",
  });

  expect(result).toMatchObject({
    dateBasis: "order_placement_and_refund_recorded_at",
    refundsIncluded: true,
    ordersIncluded: 0,
    refundsIncludedCount: 1,
    complete: true,
    totalsByCurrency: [{ currency: "USD", taxAmount: -260 }],
    byDateAndRate: [
      { date: "2026-02-02", currency: "USD", rateId: "reduced", taxAmount: -30 },
      { date: "2026-02-02", currency: "USD", rateId: "standard", taxAmount: -230 },
    ],
  });
});

it("uses the placement date for original tax and subtracts refund tax on its own date", () => {
  const result = buildOrderTaxReport({
    orders: [fact()],
    startDate: "2026-01-31",
    endDate: "2026-02-02",
    timeZone: "UTC",
  });

  expect(result).toMatchObject({
    ordersIncluded: 1,
    refundsIncludedCount: 1,
    complete: true,
    totalsByCurrency: [{ currency: "USD", taxAmount: 190 }],
    byDateAndRate: [
      { date: "2026-01-31", currency: "USD", rateId: "reduced", taxAmount: 100 },
      { date: "2026-01-31", currency: "USD", rateId: "standard", taxAmount: 350 },
      { date: "2026-02-02", currency: "USD", rateId: "reduced", taxAmount: -30 },
      { date: "2026-02-02", currency: "USD", rateId: "standard", taxAmount: -230 },
    ],
  });
});

it("marks a historical Stripe refund with no provider creation time incomplete", () => {
  const refund = { ...allocatedManualRefund(), method: "stripe", refundedAt: undefined };
  const result = buildOrderTaxReport({
    orders: [fact({ refundLedger: { orderId: "order-1", entries: [refund] } })],
    startDate: "2026-02-02",
    endDate: "2026-02-02",
    timeZone: "UTC",
  });

  expect(result).toMatchObject({
    refundsIncludedCount: 0,
    refundsMissingRecordedAt: 1,
    complete: false,
    totalsByCurrency: [],
  });
});

it("ignores a provider-confirmed failed refund without changing tax or completeness", () => {
  const failed = {
    requestId: "44444444-4444-4444-8444-444444444444",
    digest: "c".repeat(64),
    actor: "staff-1",
    amount: 1750,
    currency: "USD",
    method: "stripe",
    status: "provider_failed",
    providerStatus: "failed",
    createdAt: refundDate,
  };
  const result = buildOrderTaxReport({
    orders: [
      fact({
        placedAt: "2026-02-02T12:00:00.000Z",
        status: "paid",
        refundedAmount: 0,
        refundLedger: { orderId: "order-1", entries: [failed] },
      }),
    ],
    startDate: "2026-02-02",
    endDate: "2026-02-02",
    timeZone: "UTC",
  });

  expect(result).toMatchObject({
    refundsIncludedCount: 0,
    refundsMissingRecordedAt: 0,
    refundsMissingTaxAllocation: 0,
    unconfirmedRefunds: 0,
    complete: true,
    totalsByCurrency: [{ currency: "USD", taxAmount: 450 }],
  });
});

it("keeps missing refund tax allocation, unknown provider outcomes and marketplace refunds explicit", () => {
  const amountOnly = {
    ...allocatedManualRefund(),
    requestId: "22222222-2222-4222-8222-222222222222",
    amount: 100,
    components: undefined,
  };
  const pending = {
    requestId: "33333333-3333-4333-8333-333333333333",
    digest: "b".repeat(64),
    actor: "staff-1",
    amount: 100,
    currency: "USD",
    method: "stripe",
    status: "provider_unknown",
    providerStatus: "pending",
    createdAt: refundDate,
  };
  const result = buildOrderTaxReport({
    orders: [
      fact({
        refundedAmount: 100,
        refundLedger: { orderId: "order-1", entries: [amountOnly, pending] },
      }),
      fact({
        orderId: "market-order",
        refundedAmount: 0,
        isMarketplace: true,
        marketplaceRefundedAmount: 100,
        refundLedger: { orderId: "market-order", entries: [] },
      }),
    ],
    startDate: "2026-02-02",
    endDate: "2026-02-02",
    timeZone: "UTC",
  });

  expect(result).toMatchObject({
    refundsMissingTaxAllocation: 1,
    unconfirmedRefunds: 1,
    marketplaceOrdersWithRefunds: 1,
    complete: false,
    totalsByCurrency: [],
  });
});

it("rejects recorded refund tax that exceeds a saved rate or disagrees with its ledger amount", () => {
  const exceedsRate = {
    ...allocatedManualRefund(),
    components: {
      items: [
        {
          variantId: "item-1",
          quantity: 1,
          amount: 2000,
          taxAmount: 500,
          taxes: [{ rateId: "standard", amount: 500 }],
        },
      ],
      fees: [],
    },
    amount: 2000,
  };
  expect(() =>
    buildOrderTaxReport({
      orders: [
        fact({
          refundedAmount: 2000,
          refundLedger: { orderId: "order-1", entries: [exceedsRate] },
        }),
      ],
      startDate: "2026-02-02",
      endDate: "2026-02-02",
      timeZone: "UTC",
    }),
  ).toThrow("exceeds the saved order tax allocation");

  const mismatched = { ...allocatedManualRefund(), amount: 1751 };
  expect(() =>
    buildOrderTaxReport({
      orders: [
        fact({ refundedAmount: 1751, refundLedger: { orderId: "order-1", entries: [mismatched] } }),
      ],
      startDate: "2026-02-02",
      endDate: "2026-02-02",
      timeZone: "UTC",
    }),
  ).toThrow("do not match the recorded refund amount");
});
