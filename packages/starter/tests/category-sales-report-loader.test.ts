import { describe, expect, it, vi } from "vite-plus/test";
import { loadCategorySalesReport } from "../src/category-sales-report-loader.ts";

const report = (items: Array<object>, comparisonItems: Array<object> = [], weekStartsOn = 1) => ({
  startDate: "2026-12-20",
  endDate: "2026-12-20",
  timeZone: "UTC",
  weekStartsOn,
  dateBasis: "order_placement",
  ordersIncluded: items.length,
  ordersMissingSalesSnapshot: 0,
  ordersMissingRefundAllocation: 0,
  complete: true,
  totalsByCurrency: [{ currency: "USD", itemsSold: 3, netSales: 4500, orders: 2 }],
  dailyTotalsByCurrency: [],
  hourlyTotalsBySlot: [],
  items,
  totalItems: items.length,
  comparisonItems,
  nextCursor: null,
});

const item = (categoryId: string, currency: string) => ({
  categoryId,
  categoryName: categoryId,
  currency,
  products: 1,
  itemsSold: 1,
  netSales: 1500,
  orders: 1,
});

describe("loadCategorySalesReport", () => {
  it("requests prior-period comparison data for the visible categories without current filters", async () => {
    const request = new Request("https://store.example.test/admin/category-sales-report");
    const currentReport = report(
      [
        item("category-home", "USD"),
        item("category-ceramics", "USD"),
        item("category-home", "EUR"),
      ],
      [],
      0,
    );
    const previousReport = report([], [item("category-home", "USD")]);
    const reportRequester = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ result: currentReport }), {
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ result: previousReport }), {
          headers: { "content-type": "application/json" },
        }),
      );

    const result = await loadCategorySalesReport(
      request,
      {
        startDate: "2026-12-20",
        endDate: "2026-12-20",
        compareTo: "previous_period",
        q: "Home",
        cursor: "20",
        sortBy: "netSales",
        direction: "asc",
      },
      reportRequester,
    );

    expect(reportRequester).toHaveBeenCalledTimes(2);
    expect(reportRequester).toHaveBeenNthCalledWith(1, request, {
      startDate: "2026-12-20",
      endDate: "2026-12-20",
      search: "Home",
      cursor: "20",
      sortBy: "netSales",
      direction: "asc",
      limit: 25,
    });
    expect(reportRequester).toHaveBeenNthCalledWith(2, request, {
      startDate: "2026-12-19",
      endDate: "2026-12-19",
      comparisonCategoryIds: ["category-home", "category-ceramics"],
      sortBy: "netSales",
      limit: 25,
    });
    expect(result.report).toEqual(currentReport);
    expect(result.periodComparison?.report).toEqual(previousReport);
  });

  it("converts a direct page number and page size into the category report offset", async () => {
    const reportRequester = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ result: report([]) }), {
        headers: { "content-type": "application/json" },
      }),
    );

    await loadCategorySalesReport(
      new Request("https://store.example.test/admin/category-sales-report"),
      {
        startDate: "2026-12-20",
        endDate: "2026-12-20",
        page: 3,
        limit: 50,
        sortBy: "category",
      },
      reportRequester,
    );

    expect(reportRequester).toHaveBeenCalledWith(expect.any(Request), {
      startDate: "2026-12-20",
      endDate: "2026-12-20",
      cursor: "100",
      sortBy: "category",
      limit: 50,
    });
  });

  it("uses a linked product-report preset for the category comparison window", async () => {
    const reportRequester = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ result: report([]) }), {
        headers: { "content-type": "application/json" },
      }),
    );

    await loadCategorySalesReport(
      new Request("https://store.example.test/admin/category-sales-report"),
      {
        startDate: "2026-12-01",
        endDate: "2026-12-22",
        datePreset: "month_to_date",
        compareTo: "previous_period",
        sortBy: "itemsSold",
      },
      reportRequester,
    );

    expect(reportRequester).toHaveBeenNthCalledWith(
      2,
      expect.any(Request),
      expect.objectContaining({ startDate: "2026-11-01", endDate: "2026-11-22" }),
    );
  });

  it("uses explicitly selected categories when loading the prior period", async () => {
    const currentReport = report([], [item("category-home", "USD")]);
    const previousReport = report([], [item("category-home", "USD")]);
    const reportRequester = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ result: currentReport }), {
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ result: previousReport }), {
          headers: { "content-type": "application/json" },
        }),
      );

    await loadCategorySalesReport(
      new Request("https://store.example.test/admin/category-sales-report"),
      {
        startDate: "2026-12-20",
        endDate: "2026-12-20",
        compareTo: "previous_year",
        selectedCategoryIds: ["category-home"],
        sortBy: "itemsSold",
      },
      reportRequester,
      async () => new Response(null, { status: 503 }),
    );

    expect(reportRequester).toHaveBeenNthCalledWith(
      2,
      expect.any(Request),
      expect.objectContaining({
        startDate: "2025-12-20",
        endDate: "2025-12-20",
        comparisonCategoryIds: ["category-home"],
      }),
    );
  });

  it("loads category-name matches and selected zero-sale categories independently of report rows", async () => {
    const currentReport = report([]);
    const reportRequester = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ result: currentReport }), {
        headers: { "content-type": "application/json" },
      }),
    );
    const categoryPickerRequester = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          result: {
            items: [{ id: "category-outdoor", name: "Outdoor" }],
            selected: [{ id: "category-empty", name: "No Sales" }],
            missingSelectedIds: [],
            nextCursor: "50",
          },
        }),
        { headers: { "content-type": "application/json" } },
      ),
    );

    const result = await loadCategorySalesReport(
      new Request("https://store.example.test/admin/category-sales-report"),
      {
        startDate: "2026-12-20",
        endDate: "2026-12-20",
        categorySearch: "out",
        categoryPickerCursor: "50",
        selectedCategoryIds: ["category-empty"],
        sortBy: "itemsSold",
      },
      reportRequester,
      categoryPickerRequester,
    );

    expect(categoryPickerRequester).toHaveBeenCalledWith(expect.any(Request), {
      search: "out",
      cursor: "50",
      selectedCategoryIds: ["category-empty"],
    });
    expect(result.categoryPicker).toEqual({
      items: [{ id: "category-outdoor", name: "Outdoor" }],
      selected: [{ id: "category-empty", name: "No Sales" }],
      missingSelectedIds: [],
      nextCursor: "50",
    });
    expect(result.categoryPickerUnavailable).toBe(false);
  });

  it("keeps the sales report available when category picker lookup fails", async () => {
    const currentReport = report([]);
    const reportRequester = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ result: currentReport }), {
        headers: { "content-type": "application/json" },
      }),
    );

    const result = await loadCategorySalesReport(
      new Request("https://store.example.test/admin/category-sales-report"),
      {
        startDate: "2026-12-20",
        endDate: "2026-12-20",
        categorySearch: "out",
        sortBy: "itemsSold",
      },
      reportRequester,
      async () => new Response(null, { status: 503 }),
    );

    expect(result.report).toEqual(currentReport);
    expect(result.categoryPicker).toBeNull();
    expect(result.categoryPickerUnavailable).toBe(true);
  });

  it("compares a filtered category even when the current period has no row for it", async () => {
    const currentReport = report([]);
    const previousReport = report([], [item("category-home", "USD")]);
    const reportRequester = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ result: currentReport }), {
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ result: previousReport }), {
          headers: { "content-type": "application/json" },
        }),
      );

    await loadCategorySalesReport(
      new Request("https://store.example.test/admin/category-sales-report"),
      {
        startDate: "2026-12-20",
        endDate: "2026-12-20",
        compareTo: "previous_period",
        categoryId: "category-home",
        sortBy: "itemsSold",
      },
      reportRequester,
    );

    expect(reportRequester).toHaveBeenNthCalledWith(
      1,
      expect.any(Request),
      expect.objectContaining({
        categoryId: "category-home",
        comparisonCategoryIds: ["category-home"],
      }),
    );
    expect(reportRequester).toHaveBeenNthCalledWith(
      2,
      expect.any(Request),
      expect.objectContaining({
        startDate: "2026-12-19",
        comparisonCategoryIds: ["category-home"],
      }),
    );
  });

  it("makes only one request when period comparison is not selected", async () => {
    const currentReport = report([item("category-home", "USD")]);
    const reportRequester = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ result: currentReport }), {
        headers: { "content-type": "application/json" },
      }),
    );

    const result = await loadCategorySalesReport(
      new Request("https://store.example.test/admin/category-sales-report"),
      {
        startDate: "2026-12-20",
        endDate: "2026-12-20",
        sortBy: "itemsSold",
      },
      reportRequester,
    );

    expect(reportRequester).toHaveBeenCalledTimes(1);
    expect(result.report).toEqual(currentReport);
    expect(result.periodComparison).toBeNull();
  });

  it("preserves the current report when the prior-period response is malformed", async () => {
    const currentReport = report([item("category-home", "USD")]);
    const reportRequester = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ result: currentReport }), {
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ result: { malformed: true } }), {
          headers: { "content-type": "application/json" },
        }),
      );

    const result = await loadCategorySalesReport(
      new Request("https://store.example.test/admin/category-sales-report"),
      {
        startDate: "2026-12-20",
        endDate: "2026-12-20",
        compareTo: "previous_period",
        sortBy: "itemsSold",
      },
      reportRequester,
    );

    expect(result.report).toEqual(currentReport);
    expect(result.reportUnavailable).toBe(false);
    expect(result.periodComparison?.report).toBeNull();
    expect(result.periodComparison?.reportUnavailable).toBe(true);
  });
});
