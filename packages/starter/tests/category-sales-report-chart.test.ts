import { expect, it } from "vite-plus/test";
import { buildCategorySalesChartSeries } from "../src/category-sales-report-chart.ts";

it("fills quiet days and combines currencies for count metrics", () => {
  const result = buildCategorySalesChartSeries({
    current: {
      startDate: "2026-12-20",
      endDate: "2026-12-22",
      dailyTotalsByCurrency: [
        { date: "2026-12-20", currency: "EUR", itemsSold: 2, netSales: 1200, orders: 1 },
        { date: "2026-12-20", currency: "USD", itemsSold: 3, netSales: 4500, orders: 2 },
        { date: "2026-12-22", currency: "USD", itemsSold: 1, netSales: 1000, orders: 1 },
      ],
    },
    metric: "itemsSold",
  });

  expect(result.dates).toEqual(["2026-12-20", "2026-12-21", "2026-12-22"]);
  expect(result.series).toEqual([
    { id: "current", label: "Current period", period: "current", values: [5, 0, 1] },
  ]);
});

it("keeps net sales separate by currency and aligns comparison periods by interval position", () => {
  const result = buildCategorySalesChartSeries({
    current: {
      startDate: "2026-12-20",
      endDate: "2026-12-21",
      dailyTotalsByCurrency: [
        { date: "2026-12-20", currency: "USD", itemsSold: 1, netSales: 2500, orders: 1 },
        { date: "2026-12-21", currency: "EUR", itemsSold: 1, netSales: 900, orders: 1 },
      ],
    },
    comparison: {
      startDate: "2025-12-20",
      endDate: "2025-12-21",
      dailyTotalsByCurrency: [
        { date: "2025-12-20", currency: "USD", itemsSold: 2, netSales: 4000, orders: 1 },
        { date: "2025-12-21", currency: "USD", itemsSold: 1, netSales: 1200, orders: 1 },
      ],
    },
    metric: "netSales",
  });

  expect(result.series).toEqual([
    {
      id: "current:EUR",
      label: "Current period (EUR)",
      period: "current",
      currency: "EUR",
      values: [0, 900],
    },
    {
      id: "comparison:EUR",
      label: "Comparison period (EUR)",
      period: "comparison",
      currency: "EUR",
      values: [0, 0],
    },
    {
      id: "current:USD",
      label: "Current period (USD)",
      period: "current",
      currency: "USD",
      values: [2500, 0],
    },
    {
      id: "comparison:USD",
      label: "Comparison period (USD)",
      period: "comparison",
      currency: "USD",
      values: [4000, 1200],
    },
  ]);
});

it("adds duplicate date and currency rows without exceeding safe integer bounds", () => {
  const result = buildCategorySalesChartSeries({
    current: {
      startDate: "2026-12-20",
      endDate: "2026-12-20",
      dailyTotalsByCurrency: [
        { date: "2026-12-20", currency: "USD", itemsSold: 1, netSales: 2500, orders: 1 },
        { date: "2026-12-20", currency: "USD", itemsSold: 2, netSales: 500, orders: 1 },
      ],
    },
    metric: "netSales",
    currency: "USD",
  });

  expect(result.series[0]?.values).toEqual([3000]);
});

it("rejects chart totals beyond safe integer bounds", () => {
  expect(() =>
    buildCategorySalesChartSeries({
      current: {
        startDate: "2026-12-20",
        endDate: "2026-12-20",
        dailyTotalsByCurrency: [
          {
            date: "2026-12-20",
            currency: "USD",
            itemsSold: 1,
            netSales: Number.MAX_SAFE_INTEGER,
            orders: 1,
          },
          { date: "2026-12-20", currency: "USD", itemsSold: 1, netSales: 1, orders: 1 },
        ],
      },
      metric: "netSales",
      currency: "USD",
    }),
  ).toThrow(RangeError);
});

it("returns no chart dates for an invalid range", () => {
  const result = buildCategorySalesChartSeries({
    current: { startDate: "2026-12-22", endDate: "2026-12-20", dailyTotalsByCurrency: [] },
    metric: "orders",
  });

  expect(result).toEqual({ dates: [], series: [] });
});
