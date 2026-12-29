import { expect, it } from "vite-plus/test";
import { buildOrderProfitReport } from "../src/order-profit-report.ts";

const base = {
  orderId: "order",
  placedAt: "2026-12-20T10:00:00.000Z",
  status: "paid",
  paymentStatus: "paid",
  currency: "USD",
  refundedAmount: 0,
  items: [{ variantId: "blue", quantity: 2, unitAmount: 2500, unitCostAmount: 1000 }],
  pricingSnapshot: {
    currency: "USD",
    adjustments: { discount: 500 },
    coupon: { discount: 500, lineDiscounts: [{ variantId: "blue", amount: 500 }] },
  },
  refundLedger: { orderId: "order", entries: [] },
};
const range = { startDate: "2026-12-20", endDate: "2026-12-20", timeZone: "UTC" };

it("reconciles merchandise discounts and recorded item refunds with saved costs", () => {
  const refunded = {
    ...base,
    status: "partially_refunded",
    paymentStatus: "partially_refunded",
    refundedAmount: 2250,
    refundLedger: {
      orderId: "order",
      entries: [
        {
          requestId: "f01cbf0a-418b-42e2-99f2-e20432cfd403",
          digest: "a".repeat(64),
          actor: "staff",
          amount: 2250,
          currency: "USD",
          status: "recorded",
          externalReference: "refund-1",
          createdAt: 1_797_769_200_000,
          components: {
            items: [{ variantId: "blue", quantity: 1, amount: 2250, taxAmount: 0, taxes: [] }],
            fees: [],
          },
        },
      ],
    },
  };
  expect(buildOrderProfitReport({ ...range, orders: [refunded] })).toMatchObject({
    complete: true,
    totalsByCurrency: [
      { currency: "USD", orders: 1, netSales: 2250, costOfGoods: 1000, grossProfit: 1250 },
    ],
  });
});

it("keeps currencies separate and distinguishes missing cost from zero", () => {
  const unknown = {
    ...base,
    orderId: "unknown",
    refundLedger: undefined,
    items: [{ variantId: "blue", quantity: 2, unitAmount: 2500 }],
  };
  const zero = {
    ...base,
    orderId: "zero",
    currency: "EUR",
    refundLedger: undefined,
    pricingSnapshot: { ...base.pricingSnapshot, currency: "EUR" },
    items: [{ variantId: "blue", quantity: 2, unitAmount: 2500, unitCostAmount: 0 }],
  };
  expect(buildOrderProfitReport({ ...range, orders: [unknown, zero] })).toMatchObject({
    complete: false,
    totalsByCurrency: [
      { currency: "EUR", netSales: 4500, costOfGoods: 0, grossProfit: 4500 },
      {
        currency: "USD",
        netSales: 4500,
        costOfGoods: null,
        grossProfit: null,
        ordersMissingCost: 1,
      },
    ],
  });
});

it("does not invent profit for unallocated refunds or include unpaid orders", () => {
  const pending = { ...base, refundedAmount: 100, refundLedger: undefined };
  expect(
    buildOrderProfitReport({ ...range, orders: [pending, { ...base, status: "cancelled" }] }),
  ).toMatchObject({
    complete: false,
    totalsByCurrency: [
      {
        currency: "USD",
        orders: 1,
        ordersMissingSales: 1,
        netSales: null,
        costOfGoods: null,
        grossProfit: null,
      },
    ],
  });
  expect(() =>
    buildOrderProfitReport({ ...range, orders: [{ ...base, refundedAmount: -1 }] }),
  ).toThrow();
});

it("reports independently known costs when the sales snapshot is missing", () => {
  const missingSales = { ...base, pricingSnapshot: undefined };
  expect(buildOrderProfitReport({ ...range, orders: [missingSales] })).toMatchObject({
    complete: false,
    totalsByCurrency: [
      {
        currency: "USD",
        orders: 1,
        ordersMissingSales: 1,
        ordersMissingCost: 0,
        netSales: null,
        costOfGoods: 2000,
        grossProfit: null,
      },
    ],
  });
});

it("does not infer remaining costs from unallocated refunds", () => {
  const unallocated = { ...base, refundedAmount: 100, refundLedger: undefined };
  const missingCost = {
    ...base,
    pricingSnapshot: undefined,
    items: [{ variantId: "blue", quantity: 2, unitAmount: 2500 }],
  };
  expect(buildOrderProfitReport({ ...range, orders: [unallocated, missingCost] })).toMatchObject({
    complete: false,
    totalsByCurrency: [
      {
        currency: "USD",
        orders: 2,
        ordersMissingSales: 2,
        ordersMissingCost: 2,
        netSales: null,
        costOfGoods: null,
        grossProfit: null,
      },
    ],
  });
});

it("uses recorded item quantities for costs even when prices are unavailable", () => {
  const order = {
    ...base,
    pricingSnapshot: undefined,
    refundedAmount: 2250,
    refundLedger: {
      orderId: "order",
      entries: [
        {
          requestId: "f01cbf0a-418b-42e2-99f2-e20432cfd403",
          digest: "a".repeat(64),
          actor: "staff",
          amount: 2250,
          currency: "USD",
          status: "recorded",
          externalReference: "refund-1",
          createdAt: 1_797_769_200_000,
          components: {
            items: [{ variantId: "blue", quantity: 1, amount: 2250, taxAmount: 0, taxes: [] }],
            fees: [],
          },
        },
      ],
    },
  };
  expect(buildOrderProfitReport({ ...range, orders: [order] })).toMatchObject({
    complete: false,
    totalsByCurrency: [
      {
        ordersMissingSales: 1,
        ordersMissingCost: 0,
        netSales: null,
        costOfGoods: 1000,
        grossProfit: null,
      },
    ],
  });
});
