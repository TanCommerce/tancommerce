import { expect, it } from "vite-plus/test";
import {
  buildCategorySalesChartSeries,
  buildSelectedProductComparisonChartSegments,
  buildSelectedVariantComparisonChartSegments,
  getCategorySalesChartBucketCount,
  getCategorySalesChartIntervals,
} from "../src/category-sales-report-chart.ts";

it("builds separate product comparison series and zero-fills selected products without sales", () => {
  const segments = buildSelectedProductComparisonChartSegments({
    current: {
      startDate: "2026-12-20",
      endDate: "2026-12-21",
      timeZone: "UTC",
      dailyTotalsByProduct: [
        {
          productId: "product-a",
          date: "2026-12-20",
          currency: "USD",
          itemsSold: 2,
          netSales: 2000,
          orders: 1,
        },
        {
          productId: "product-b",
          date: "2026-12-21",
          currency: "USD",
          itemsSold: 3,
          netSales: 3000,
          orders: 1,
        },
      ],
    },
    comparison: {
      startDate: "2025-12-20",
      endDate: "2025-12-21",
      timeZone: "UTC",
      dailyTotalsByProduct: [
        {
          productId: "product-a",
          date: "2025-12-20",
          currency: "USD",
          itemsSold: 1,
          netSales: 1000,
          orders: 1,
        },
        {
          productId: "product-a",
          date: "2025-12-21",
          currency: "USD",
          itemsSold: 1,
          netSales: 1000,
          orders: 1,
        },
      ],
    },
    products: [
      { id: "product-a", title: "Product A" },
      { id: "product-b", title: "Product B" },
      { id: "product-c", title: "Product C without sales" },
    ],
    metric: "itemsSold",
  });

  expect(
    segments.map(({ productTitle, dates, series }) => ({ productTitle, dates, series })),
  ).toEqual([
    {
      productTitle: "Product A",
      dates: ["2026-12-20", "2026-12-21"],
      series: [
        {
          id: "product-a:current",
          label: "Product A · Current period",
          period: "current",
          values: [2, 0],
        },
        {
          id: "product-a:comparison",
          label: "Product A · Comparison period",
          period: "comparison",
          values: [1, 1],
        },
      ],
    },
    {
      productTitle: "Product B",
      dates: ["2026-12-20", "2026-12-21"],
      series: [
        {
          id: "product-b:current",
          label: "Product B · Current period",
          period: "current",
          values: [0, 3],
        },
        {
          id: "product-b:comparison",
          label: "Product B · Comparison period",
          period: "comparison",
          values: [0, 0],
        },
      ],
    },
    {
      productTitle: "Product C without sales",
      dates: ["2026-12-20", "2026-12-21"],
      series: [
        {
          id: "product-c:current",
          label: "Product C without sales · Current period",
          period: "current",
          values: [0, 0],
        },
        {
          id: "product-c:comparison",
          label: "Product C without sales · Comparison period",
          period: "comparison",
          values: [0, 0],
        },
      ],
    },
  ]);
});

it("zero-fills each sold variant across current and comparison periods", () => {
  const segments = buildSelectedVariantComparisonChartSegments({
    current: {
      startDate: "2026-12-20",
      endDate: "2026-12-21",
      timeZone: "UTC",
      dailyTotalsByVariant: [
        {
          variantId: "mug-blue",
          date: "2026-12-20",
          currency: "USD",
          itemsSold: 2,
          netSales: 2000,
          orders: 1,
        },
      ],
    },
    comparison: {
      startDate: "2025-12-20",
      endDate: "2025-12-21",
      timeZone: "UTC",
      dailyTotalsByVariant: [
        {
          variantId: "mug-red",
          date: "2025-12-21",
          currency: "USD",
          itemsSold: 3,
          netSales: 3000,
          orders: 1,
        },
      ],
    },
    variants: [
      { id: "mug-blue", label: "MUG-BLUE" },
      { id: "mug-red", label: "MUG-RED" },
    ],
    metric: "itemsSold",
  });

  expect(segments.map(({ productTitle, series }) => ({ productTitle, series }))).toEqual([
    {
      productTitle: "MUG-BLUE",
      series: [
        {
          id: "mug-blue:current",
          label: "MUG-BLUE · Current period",
          period: "current",
          values: [2, 0],
        },
        {
          id: "mug-blue:comparison",
          label: "MUG-BLUE · Comparison period",
          period: "comparison",
          values: [0, 0],
        },
      ],
    },
    {
      productTitle: "MUG-RED",
      series: [
        {
          id: "mug-red:current",
          label: "MUG-RED · Current period",
          period: "current",
          values: [0, 0],
        },
        {
          id: "mug-red:comparison",
          label: "MUG-RED · Comparison period",
          period: "comparison",
          values: [0, 3],
        },
      ],
    },
  ]);
});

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
  expect(result.labels).toEqual(["2026-12-20", "2026-12-21", "2026-12-22"]);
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

it("keeps revenue currency metrics separate and supports the report metric fields", () => {
  const result = buildCategorySalesChartSeries({
    current: {
      startDate: "2026-12-20",
      endDate: "2026-12-20",
      dailyTotalsByCurrency: [
        {
          date: "2026-12-20",
          currency: "EUR",
          itemsSold: 1,
          netSales: 900,
          orders: 1,
          grossSales: 1000,
          returns: 100,
          coupons: 0,
          taxes: 180,
          shipping: 0,
          totalSales: 1080,
        },
        {
          date: "2026-12-20",
          currency: "USD",
          itemsSold: 1,
          netSales: 1900,
          orders: 1,
          grossSales: 2000,
          returns: 100,
          coupons: 0,
          taxes: 360,
          shipping: 0,
          totalSales: 2260,
        },
      ],
    },
    metric: "grossSales",
  });

  expect(result.series).toEqual([
    {
      id: "current:EUR",
      label: "Current period (EUR)",
      period: "current",
      currency: "EUR",
      values: [1000],
    },
    {
      id: "current:USD",
      label: "Current period (USD)",
      period: "current",
      currency: "USD",
      values: [2000],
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

it("preserves negative refund-event values in revenue chart series", () => {
  const result = buildCategorySalesChartSeries({
    current: {
      startDate: "2026-12-20",
      endDate: "2026-12-21",
      dailyTotalsByCurrency: [
        { date: "2026-12-20", currency: "USD", itemsSold: 1, netSales: 2000, orders: 1 },
        { date: "2026-12-21", currency: "USD", itemsSold: -1, netSales: -900, orders: 0 },
      ],
    },
    metric: "itemsSold",
  });

  expect(result.series[0]?.values).toEqual([1, -1]);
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

  expect(result).toEqual({ dates: [], labels: [], series: [] });
});

it("charts one-day hourly totals by store-local slot and aligns comparison positions", () => {
  const current = {
    startDate: "2026-11-01",
    endDate: "2026-11-01",
    dailyTotalsByCurrency: [],
    hourlyTotalsBySlot: [
      {
        hour: "01:00",
        utcOffset: "-04:00",
        totalsByCurrency: [
          { currency: "EUR", itemsSold: 1, netSales: 400, orders: 1 },
          { currency: "USD", itemsSold: 1, netSales: 1000, orders: 1 },
        ],
      },
      {
        hour: "01:00",
        utcOffset: "-05:00",
        totalsByCurrency: [{ currency: "USD", itemsSold: 2, netSales: 2000, orders: 1 }],
      },
      { hour: "02:00", utcOffset: "-05:00", totalsByCurrency: [] },
    ],
  };
  const comparison = {
    startDate: "2025-11-01",
    endDate: "2025-11-01",
    dailyTotalsByCurrency: [],
    hourlyTotalsBySlot: [
      {
        hour: "00:00",
        utcOffset: "-04:00",
        totalsByCurrency: [{ currency: "USD", itemsSold: 5, netSales: 5000, orders: 2 }],
      },
      {
        hour: "01:00",
        utcOffset: "-04:00",
        totalsByCurrency: [{ currency: "USD", itemsSold: 6, netSales: 6000, orders: 3 }],
      },
    ],
  };

  const counts = buildCategorySalesChartSeries({
    current,
    comparison,
    metric: "itemsSold",
    interval: "hour",
  });
  expect(counts.labels).toEqual(["01:00 UTC-04:00", "01:00 UTC-05:00", "02:00 UTC-05:00"]);
  expect(counts.series.map(({ values }) => values)).toEqual([
    [2, 2, 0],
    [5, 6, 0],
  ]);

  const sales = buildCategorySalesChartSeries({
    current,
    metric: "netSales",
    interval: "hour",
    currency: "USD",
  });
  expect(sales.series).toEqual([
    {
      id: "current:USD",
      label: "Current period (USD)",
      period: "current",
      currency: "USD",
      values: [1000, 2000, 0],
    },
  ]);
});

it("offers WooCommerce-documented calendar intervals according to the selected range length", () => {
  expect(getCategorySalesChartIntervals("2026-12-20", "2026-12-20")).toEqual(["day", "hour"]);
  expect(getCategorySalesChartIntervals("2026-12-20", "2026-12-26")).toEqual(["day", "week"]);
  expect(getCategorySalesChartIntervals("2026-12-20", "2026-12-27")).toEqual(["day", "week"]);
  expect(getCategorySalesChartIntervals("2026-12-20", "2027-01-16")).toEqual([
    "day",
    "week",
    "month",
  ]);
  expect(getCategorySalesChartIntervals("2026-12-20", "2027-01-17")).toEqual([
    "day",
    "week",
    "month",
  ]);
  expect(getCategorySalesChartIntervals("2026-12-20", "2027-03-19")).toEqual([
    "day",
    "week",
    "month",
    "quarter",
  ]);
  expect(getCategorySalesChartIntervals("2026-12-20", "2027-12-19")).toEqual([
    "day",
    "week",
    "month",
    "quarter",
  ]);
  expect(getCategorySalesChartIntervals("2026-12-20", "2027-12-20")).toEqual([
    "day",
    "week",
    "month",
    "quarter",
    "year",
  ]);
  expect(getCategorySalesChartBucketCount("2026-12-20", "2026-12-26", "week")).toBe(2);
  expect(getCategorySalesChartBucketCount("2026-01-01", "2027-12-31", "quarter")).toBe(8);
  expect(getCategorySalesChartBucketCount("2026-12-20", "2026-12-20", "hour")).toBe(25);
});

it("aggregates day totals into Monday-based week buckets and fills quiet weeks", () => {
  const result = buildCategorySalesChartSeries({
    current: {
      startDate: "2026-12-30",
      endDate: "2027-01-05",
      dailyTotalsByCurrency: [
        { date: "2026-12-30", currency: "USD", itemsSold: 2, netSales: 200, orders: 1 },
        { date: "2027-01-02", currency: "USD", itemsSold: 3, netSales: 300, orders: 2 },
        { date: "2027-01-05", currency: "EUR", itemsSold: 4, netSales: 400, orders: 1 },
      ],
    },
    metric: "orders",
    interval: "week",
  });

  expect(result.dates).toEqual(["2026-12-28", "2027-01-04"]);
  expect(result.labels).toEqual(["2026-12-28", "2027-01-04"]);
  expect(result.series[0]?.values).toEqual([3, 1]);
});

it("uses Sunday and Saturday week starts for bucket boundaries and quiet weeks", () => {
  const current = {
    startDate: "2026-12-30",
    endDate: "2027-01-05",
    dailyTotalsByCurrency: [
      { date: "2026-12-30", currency: "USD", itemsSold: 2, netSales: 200, orders: 1 },
      { date: "2027-01-02", currency: "USD", itemsSold: 3, netSales: 300, orders: 2 },
      { date: "2027-01-05", currency: "EUR", itemsSold: 4, netSales: 400, orders: 1 },
    ],
  };

  const sunday = buildCategorySalesChartSeries({
    current: { ...current, weekStartsOn: 0 },
    metric: "itemsSold",
    interval: "week",
  });
  expect(sunday.dates).toEqual(["2026-12-27", "2027-01-03"]);
  expect(sunday.series[0]?.values).toEqual([5, 4]);

  const saturday = buildCategorySalesChartSeries({
    current: { ...current, weekStartsOn: 6 },
    metric: "orders",
    interval: "week",
  });
  expect(saturday.dates).toEqual(["2026-12-26", "2027-01-02"]);
  expect(saturday.series[0]?.values).toEqual([1, 3]);
  expect(getCategorySalesChartBucketCount("2026-12-30", "2027-01-05", "week", 0)).toBe(2);
  expect(getCategorySalesChartBucketCount("2026-12-30", "2027-01-05", "week", 6)).toBe(2);
});

it("rejects a week start outside the seven-day calendar", () => {
  expect(() => getCategorySalesChartBucketCount("2026-12-30", "2027-01-05", "week", 7)).toThrow(
    RangeError,
  );
});

it("does not include daily totals outside the selected date range even when they share a bucket", () => {
  const result = buildCategorySalesChartSeries({
    current: {
      startDate: "2026-12-30",
      endDate: "2027-01-05",
      dailyTotalsByCurrency: [
        { date: "2026-12-28", currency: "USD", itemsSold: 100, netSales: 100, orders: 100 },
        { date: "2026-12-30", currency: "USD", itemsSold: 2, netSales: 200, orders: 1 },
        { date: "2027-01-06", currency: "USD", itemsSold: 100, netSales: 100, orders: 100 },
      ],
    },
    metric: "itemsSold",
    interval: "week",
  });

  expect(result.series[0]?.values).toEqual([2, 0]);
});

it("aggregates month, quarter, and year intervals without combining unlike sales currencies", () => {
  const dailyTotalsByCurrency = [
    { date: "2026-12-31", currency: "USD", itemsSold: 1, netSales: 1200, orders: 1 },
    { date: "2027-01-01", currency: "USD", itemsSold: 2, netSales: 2400, orders: 2 },
    { date: "2027-04-01", currency: "EUR", itemsSold: 3, netSales: 3600, orders: 1 },
  ];
  const range = {
    startDate: "2026-12-31",
    endDate: "2027-04-01",
    dailyTotalsByCurrency,
  };

  const months = buildCategorySalesChartSeries({
    current: range,
    metric: "netSales",
    interval: "month",
  });
  expect(months.labels).toEqual(["2026-12", "2027-01", "2027-02", "2027-03", "2027-04"]);
  expect(months.series.find((series) => series.id === "current:USD")?.values).toEqual([
    1200, 2400, 0, 0, 0,
  ]);
  expect(months.series.find((series) => series.id === "current:EUR")?.values).toEqual([
    0, 0, 0, 0, 3600,
  ]);

  const quarters = buildCategorySalesChartSeries({
    current: range,
    metric: "itemsSold",
    interval: "quarter",
  });
  expect(quarters.labels).toEqual(["2026 Q4", "2027 Q1", "2027 Q2"]);
  expect(quarters.series[0]?.values).toEqual([1, 2, 3]);

  const years = buildCategorySalesChartSeries({
    current: range,
    metric: "orders",
    interval: "year",
  });
  expect(years.labels).toEqual(["2026", "2027"]);
  expect(years.series[0]?.values).toEqual([1, 3]);
});

it("aligns comparison values by interval position while retaining current-period labels", () => {
  const result = buildCategorySalesChartSeries({
    current: {
      startDate: "2026-01-01",
      endDate: "2026-02-28",
      dailyTotalsByCurrency: [
        { date: "2026-01-01", currency: "USD", itemsSold: 2, netSales: 100, orders: 1 },
        { date: "2026-02-28", currency: "USD", itemsSold: 3, netSales: 200, orders: 1 },
      ],
    },
    comparison: {
      startDate: "2025-12-01",
      endDate: "2026-01-31",
      dailyTotalsByCurrency: [
        { date: "2025-12-01", currency: "USD", itemsSold: 5, netSales: 500, orders: 2 },
        { date: "2026-01-31", currency: "USD", itemsSold: 7, netSales: 700, orders: 3 },
      ],
    },
    metric: "itemsSold",
    interval: "month",
  });

  expect(result.labels).toEqual(["2026-01", "2026-02"]);
  expect(result.series[1]?.values).toEqual([5, 7]);
});
