import { expect, it } from "vite-plus/test";
import { buildRevenueIndicatorMetrics } from "../src/revenue-report-metrics.ts";

type TestTotal = {
  currency: string;
  orders: number;
  itemsSold: number | null;
  complete: boolean;
  grossSales: number | null;
  returns: number | null;
  coupons: number | null;
  netSales: number | null;
  taxes: number | null;
  shipping: number | null;
  totalSales: number | null;
};

function total(currency: string, values: Partial<TestTotal> = {}) {
  return { ...baseTotal(currency), ...values };
}

function baseTotal(currency: string): TestTotal {
  return {
    currency,
    orders: 2,
    itemsSold: 3,
    complete: true,
    grossSales: 3000,
    returns: 0,
    coupons: 0,
    netSales: 3000,
    taxes: 540,
    shipping: 0,
    totalSales: 3540,
  };
}

it("keeps revenue amounts separate by currency and compares orders as counts", () => {
  const metrics = buildRevenueIndicatorMetrics(
    [total("USD"), { ...total("EUR"), orders: 1, itemsSold: 1, totalSales: 1180 }],
    [
      { ...total("USD"), orders: 1, itemsSold: 1, totalSales: 1770 },
      { ...total("GBP"), orders: 1, itemsSold: 2, totalSales: 2000 },
    ],
    true,
  );

  expect(metrics.find((metric) => metric.id === "totalSales:USD")).toMatchObject({
    current: 3540,
    comparison: 1770,
    change: { status: "calculated", ratio: 1 },
  });
  expect(metrics.find((metric) => metric.id === "totalSales:EUR")).toMatchObject({
    current: 1180,
    comparison: 0,
    change: { status: "new" },
  });
  expect(metrics.find((metric) => metric.id === "totalSales:GBP")).toMatchObject({
    current: 0,
    comparison: 2000,
    change: { status: "calculated", ratio: -1 },
  });
  expect(metrics.find((metric) => metric.id === "orders")).toMatchObject({
    current: 3,
    comparison: 2,
    change: { status: "calculated", ratio: 0.5 },
  });
});

it("does not invent changes when a period or indicator is incomplete", () => {
  const metrics = buildRevenueIndicatorMetrics(
    [total("USD", { netSales: null, itemsSold: null })],
    [total("USD")],
    false,
  );

  expect(metrics.find((metric) => metric.id === "netSales:USD")).toMatchObject({
    current: null,
    comparison: 3000,
    change: { status: "incomplete" },
  });
  expect(metrics.find((metric) => metric.id === "itemsSold")).toMatchObject({
    current: null,
    comparison: 3,
    change: { status: "incomplete" },
  });
  expect(metrics.find((metric) => metric.id === "orders")).toMatchObject({
    current: 2,
    comparison: 2,
    change: { status: "incomplete" },
  });
});

it("uses current totals without fabricating a comparison", () => {
  const metrics = buildRevenueIndicatorMetrics([total("USD")]);
  expect(metrics.find((metric) => metric.id === "grossSales:USD")).toMatchObject({
    current: 3000,
    comparison: null,
    change: { status: "not_compared" },
  });
});
