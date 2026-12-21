import { describe, expect, it } from "vite-plus/test";
import { buildCategorySalesSummaryMetrics } from "../src/category-sales-report-metrics.ts";

const total = (
  currency: string,
  values: { itemsSold?: number; netSales?: number; orders?: number } = {},
) => ({
  currency,
  itemsSold: values.itemsSold ?? 0,
  netSales: values.netSales ?? 0,
  orders: values.orders ?? 0,
});

describe("buildCategorySalesSummaryMetrics", () => {
  it("aggregates counts across currencies and keeps sales comparisons currency-specific", () => {
    const metrics = buildCategorySalesSummaryMetrics(
      [
        total("USD", { itemsSold: 5, netSales: 7500, orders: 3 }),
        total("EUR", { itemsSold: 1, netSales: 1200, orders: 1 }),
      ],
      [total("USD", { itemsSold: 4, netSales: 6000, orders: 2 }), total("EUR")],
      true,
    );

    expect(metrics).toEqual([
      {
        id: "itemsSold",
        label: "Items sold",
        current: 6,
        comparison: 4,
        change: { status: "calculated", ratio: 0.5 },
      },
      {
        id: "netSales:EUR",
        label: "Net sales",
        currency: "EUR",
        current: 1200,
        comparison: 0,
        change: { status: "new" },
      },
      {
        id: "netSales:USD",
        label: "Net sales",
        currency: "USD",
        current: 7500,
        comparison: 6000,
        change: { status: "calculated", ratio: 0.25 },
      },
      {
        id: "orders",
        label: "Orders",
        current: 4,
        comparison: 2,
        change: { status: "calculated", ratio: 1 },
      },
    ]);
  });

  it("marks zero-to-zero as unchanged and suppresses trends for incomplete data", () => {
    const unchanged = buildCategorySalesSummaryMetrics([total("USD")], [total("USD")], true);
    const incomplete = buildCategorySalesSummaryMetrics(
      [total("USD", { itemsSold: 3, netSales: 3000, orders: 2 })],
      [total("USD", { itemsSold: 2, netSales: 2000, orders: 1 })],
      false,
    );

    expect(unchanged[0]?.change).toEqual({ status: "calculated", ratio: 0 });
    expect(incomplete.every((metric) => metric.change.status === "incomplete")).toBe(true);
    expect(incomplete[0]?.comparison).toBe(2);
  });

  it("returns current-period values without inventing a comparison", () => {
    const metrics = buildCategorySalesSummaryMetrics([
      total("USD", { itemsSold: 2, netSales: 5000, orders: 1 }),
    ]);

    expect(metrics[0]).toEqual({
      id: "itemsSold",
      label: "Items sold",
      current: 2,
      comparison: null,
      change: { status: "not_compared" },
    });
    expect(metrics.find((metric) => metric.id === "netSales:USD")?.comparison).toBeNull();
  });
});
