import { describe, expect, it, vi } from "vite-plus/test";
import { loadProductSalesReport } from "../src/routes/admin.product-sales-report.tsx";

const makeReport = (startDate: string, endDate: string) => ({
  startDate,
  endDate,
  timeZone: "UTC",
  dateBasis: "order_placement" as const,
  refundAttribution: "refund_event_date" as const,
  groupBy: "variant" as const,
  ordersIncluded: 1,
  ordersMissingSalesSnapshot: 0,
  ordersMissingRefundAllocation: 0,
  complete: true,
  totalItems: 0,
  totalsByCurrency: [{ currency: "USD", itemsSold: 2, netSales: 4500, orders: 1 }],
  items: [],
  nextCursor: null,
});

const response = (result: unknown, status = 200) =>
  new Response(JSON.stringify({ result }), {
    status,
    headers: { "content-type": "application/json" },
  });

describe("loadProductSalesReport period comparisons", () => {
  it("never turns report URL values into a CMS operation or endpoint", async () => {
    const request = new Request("https://store.example.test/admin/product-sales-report");
    const reportRequester = vi
      .fn()
      .mockResolvedValue(response(makeReport("2026-12-20", "2026-12-20")));
    const search = Object.assign(
      {
        startDate: "2026-12-20",
        endDate: "2026-12-20",
        groupBy: "variant" as const,
        sortBy: "itemsSold" as const,
      },
      {
        report: "../wp/v2/settings?_method=POST&title=x",
        endpoint: "/wc-analytics/../../wp/v2/settings",
      },
    );

    await loadProductSalesReport(request, search, reportRequester);

    expect(reportRequester).toHaveBeenCalledTimes(1);
    expect(reportRequester).toHaveBeenCalledWith(
      request,
      expect.objectContaining({ startDate: "2026-12-20", endDate: "2026-12-20" }),
    );
    expect(reportRequester.mock.calls[0]?.[1]).not.toHaveProperty("report");
    expect(reportRequester.mock.calls[0]?.[1]).not.toHaveProperty("endpoint");
  });

  it("passes the selected page size and page offset to the report request", async () => {
    const request = new Request("https://store.example.test/admin/product-sales-report");
    const current = makeReport("2026-12-20", "2026-12-20");
    const previous = makeReport("2026-12-19", "2026-12-19");
    const reportRequester = vi
      .fn()
      .mockResolvedValueOnce(response(current))
      .mockResolvedValueOnce(response(previous));

    await loadProductSalesReport(
      request,
      {
        startDate: "2026-12-20",
        endDate: "2026-12-20",
        compareTo: "previous_period",
        groupBy: "variant",
        sortBy: "itemsSold",
        cursor: "100",
        limit: 50,
      },
      reportRequester,
    );

    expect(reportRequester).toHaveBeenNthCalledWith(
      1,
      request,
      expect.objectContaining({ cursor: "100", limit: 50 }),
    );
    expect(reportRequester).toHaveBeenNthCalledWith(
      2,
      request,
      expect.objectContaining({ limit: 50 }),
    );
  });

  it("requires per-product chart totals for selected product comparisons", async () => {
    const request = new Request("https://store.example.test/admin/product-sales-report");
    const current = {
      ...makeReport("2026-12-20", "2026-12-20"),
      groupBy: "product" as const,
      items: [],
      comparisonItems: [],
      dailyTotalsByProduct: [],
      hourlyTotalsByProductSlot: [],
    };
    const previous = {
      ...makeReport("2026-12-19", "2026-12-19"),
      groupBy: "product" as const,
      items: [],
      comparisonItems: [],
      dailyTotalsByProduct: [],
      hourlyTotalsByProductSlot: [],
    };
    const reportRequester = vi
      .fn()
      .mockResolvedValueOnce(response(current))
      .mockResolvedValueOnce(response(previous));

    const result = await loadProductSalesReport(
      request,
      {
        startDate: "2026-12-20",
        endDate: "2026-12-20",
        compareTo: "previous_period",
        groupBy: "product",
        selectedProductIds: ["product-a", "product-b"],
        sortBy: "itemsSold",
      },
      reportRequester,
    );

    expect(reportRequester).toHaveBeenCalledTimes(2);
    expect(reportRequester).toHaveBeenNthCalledWith(
      1,
      request,
      expect.objectContaining({ comparisonProductIds: ["product-a", "product-b"] }),
    );
    expect(reportRequester).toHaveBeenNthCalledWith(
      2,
      request,
      expect.objectContaining({ comparisonProductIds: ["product-a", "product-b"] }),
    );
    expect(result.report).toEqual(current);
    expect(result.periodComparison).toMatchObject({
      report: previous,
      reportUnavailable: false,
    });
  });

  it("fails closed when selected-product chart totals are missing or malformed", async () => {
    const malformedCurrent = {
      ...makeReport("2026-12-20", "2026-12-20"),
      groupBy: "product" as const,
      items: [],
      comparisonItems: [],
    };
    const reportRequester = vi.fn().mockResolvedValue(response(malformedCurrent));
    const result = await loadProductSalesReport(
      new Request("https://store.example.test/admin/product-sales-report"),
      {
        startDate: "2026-12-20",
        endDate: "2026-12-20",
        compareTo: "previous_period",
        groupBy: "product",
        selectedProductIds: ["product-a", "product-b"],
        sortBy: "itemsSold",
      },
      reportRequester,
    );

    expect(reportRequester).toHaveBeenCalledTimes(1);
    expect(result.report).toBeNull();
    expect(result.reportUnavailable).toBe(true);
    expect(result.periodComparison).toMatchObject({ report: null, reportUnavailable: true });
  });

  it("fails closed when a variable-product report omits per-variation chart totals", async () => {
    const malformedCurrent = {
      ...makeReport("2026-12-20", "2026-12-20"),
      variationChartItems: [{ variantId: "mug-blue", sku: "MUG-BLUE" }],
    };
    const reportRequester = vi.fn().mockResolvedValue(response(malformedCurrent));
    const result = await loadProductSalesReport(
      new Request("https://store.example.test/admin/product-sales-report"),
      {
        startDate: "2026-12-20",
        endDate: "2026-12-20",
        productId: "mug",
        groupBy: "variant",
        sortBy: "itemsSold",
      },
      reportRequester,
    );

    expect(reportRequester).toHaveBeenCalledTimes(1);
    expect(result.report).toBeNull();
    expect(result.reportUnavailable).toBe(true);
  });

  it("requests the preset-aware comparison range with the current product filters", async () => {
    const request = new Request("https://store.example.test/admin/product-sales-report");
    const current = makeReport("2026-12-01", "2026-12-22");
    const previous = makeReport("2026-11-01", "2026-11-22");
    const reportRequester = vi
      .fn()
      .mockResolvedValueOnce(response(current))
      .mockResolvedValueOnce(response(previous));

    const result = await loadProductSalesReport(
      request,
      {
        datePreset: "month_to_date",
        compareTo: "previous_period",
        productId: "mug",
        groupBy: "variant",
        sortBy: "itemsSold",
      },
      reportRequester,
    );

    expect(reportRequester).toHaveBeenCalledTimes(2);
    expect(reportRequester).toHaveBeenNthCalledWith(1, request, {
      datePreset: "month_to_date",
      productId: "mug",
      groupBy: "variant",
      sortBy: "itemsSold",
      limit: 25,
    });
    expect(reportRequester).toHaveBeenNthCalledWith(2, request, {
      startDate: "2026-11-01",
      endDate: "2026-11-22",
      productId: "mug",
      groupBy: "variant",
      sortBy: "itemsSold",
      direction: "desc",
      limit: 25,
    });
    expect(result.report).toEqual(current);
    expect(result.periodComparison).toEqual({
      compareTo: "previous_period",
      startDate: "2026-11-01",
      endDate: "2026-11-22",
      report: previous,
      reportUnavailable: false,
    });
  });

  it("keeps current rows usable when the comparison request fails", async () => {
    const current = makeReport("2026-12-22", "2026-12-22");
    const reportRequester = vi
      .fn()
      .mockResolvedValueOnce(response(current))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));

    const result = await loadProductSalesReport(
      new Request("https://store.example.test/admin/product-sales-report"),
      {
        startDate: "2026-12-22",
        endDate: "2026-12-22",
        compareTo: "previous_period",
        groupBy: "variant",
        sortBy: "itemsSold",
      },
      reportRequester,
    );

    expect(result.report).toEqual(current);
    expect(result.periodComparison).toMatchObject({
      startDate: "2026-12-21",
      endDate: "2026-12-21",
      report: null,
      reportUnavailable: true,
    });
  });

  it("does not request comparison data when the current report is unavailable", async () => {
    const reportRequester = vi.fn().mockResolvedValue(new Response(null, { status: 503 }));
    const result = await loadProductSalesReport(
      new Request("https://store.example.test/admin/product-sales-report"),
      {
        startDate: "2026-12-22",
        endDate: "2026-12-22",
        compareTo: "previous_year",
        groupBy: "variant",
        sortBy: "itemsSold",
      },
      reportRequester,
    );

    expect(reportRequester).toHaveBeenCalledTimes(1);
    expect(result.report).toBeNull();
    expect(result.periodComparison).toMatchObject({ report: null, reportUnavailable: true });
  });
});
