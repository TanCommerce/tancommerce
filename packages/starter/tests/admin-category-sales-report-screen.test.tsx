// @vitest-environment jsdom
import { createElement } from "react";
import { CmsAuthProvider } from "@tanstack/cms-ui-react";
import { normalizeSession } from "@tanstack/cms-core";
import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { z } from "zod";
import { CategorySalesReportChart } from "../src/category-sales-report-chart-view.tsx";
import "./checkout-host-fixture.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("offers one-day hourly chart intervals with distinct repeated-hour labels", () => {
  const emptySummary = {
    timeZone: "America/New_York",
    weekStartsOn: 1 as const,
    dateBasis: "order_placement" as const,
    ordersIncluded: 0,
    ordersMissingSalesSnapshot: 0,
    ordersMissingRefundAllocation: 0,
    complete: true,
    totalsByCurrency: [],
    dailyTotalsByCurrency: [],
    items: [],
    totalItems: 0,
    comparisonItems: [],
    nextCursor: null,
  };
  render(
    createElement(CategorySalesReportChart, {
      current: {
        ...emptySummary,
        startDate: "2026-11-01",
        endDate: "2026-11-01",
        hourlyTotalsBySlot: [
          {
            hour: "01:00",
            utcOffset: "-04:00",
            totalsByCurrency: [{ currency: "USD", itemsSold: 1, netSales: 1000, orders: 1 }],
          },
          {
            hour: "01:00",
            utcOffset: "-05:00",
            totalsByCurrency: [{ currency: "USD", itemsSold: 2, netSales: 2000, orders: 1 }],
          },
        ],
      },
    }),
  );

  expect(screen.getByRole("combobox", { name: "Chart interval" }).textContent).toContain("Hour");
  fireEvent.change(screen.getByRole("combobox", { name: "Chart interval" }), {
    target: { value: "hour" },
  });
  expect(screen.getByRole("img", { name: /Items sold by hour/ })).toBeTruthy();
  expect(screen.getByText(/distinguish repeated daylight-saving hours/)).toBeTruthy();
  fireEvent.click(screen.getByText("View chart data"));
  expect(screen.getByRole("table").textContent).toContain("01:00 UTC-04:00");
  expect(screen.getByRole("table").textContent).toContain("01:00 UTC-05:00");
});

it("shows category totals, parent rollup behavior, category filter links, and sorting in the CMS admin shell", async () => {
  const { Route } = await import("../src/routes/admin.category-sales-report.tsx");
  const session = normalizeSession({
    id: "staff-1",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
    permissions: ["content.read"],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({
    startDate: "2026-12-20",
    endDate: "2026-12-20",
    compareTo: "previous_year",
    q: "Ceramics",
    categoryId: "category-ceramics",
    cursor: "7",
    compareIds: JSON.stringify(["category-home"]),
    sortBy: "netSales",
  });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    reportUnavailable: false,
    periodComparison: {
      compareTo: "previous_year",
      startDate: "2025-12-20",
      endDate: "2025-12-20",
      reportUnavailable: false,
      report: {
        startDate: "2025-12-20",
        endDate: "2025-12-20",
        timeZone: "UTC",
        dateBasis: "order_placement",
        ordersIncluded: 1,
        ordersMissingSalesSnapshot: 1,
        ordersMissingRefundAllocation: 0,
        complete: false,
        totalsByCurrency: [
          { currency: "USD", itemsSold: 1, netSales: 2000, orders: 1 },
          { currency: "EUR", itemsSold: 1, netSales: 3000, orders: 1 },
        ],
        items: [],
        totalItems: 0,
        comparisonItems: [
          {
            categoryId: "category-home",
            categoryName: "Home",
            currency: "USD",
            products: 1,
            itemsSold: 1,
            netSales: 3000,
            orders: 1,
          },
        ],
        nextCursor: null,
      },
    },
    categoryPicker: {
      items: [{ id: "category-ceramics", name: "Ceramics" }],
      selected: [{ id: "category-home", name: "Home" }],
      missingSelectedIds: [],
      nextCursor: "50",
    },
    categoryPickerUnavailable: false,
    report: {
      startDate: "2026-12-20",
      endDate: "2026-12-20",
      timeZone: "UTC",
      dateBasis: "order_placement",
      ordersIncluded: 2,
      ordersMissingSalesSnapshot: 0,
      ordersMissingRefundAllocation: 0,
      complete: true,
      totalsByCurrency: [{ currency: "USD", itemsSold: 2, netSales: 4500, orders: 1 }],
      items: [
        {
          categoryId: "category-ceramics",
          categoryName: "Ceramics",
          currency: "USD",
          products: 1,
          itemsSold: 2,
          netSales: 4500,
          orders: 1,
        },
        {
          categoryId: "category-home",
          categoryName: "Home",
          currency: "USD",
          products: 2,
          itemsSold: 2,
          netSales: 4500,
          orders: 1,
        },
      ],
      totalItems: 2,
      comparisonItems: [
        {
          categoryId: "category-home",
          categoryName: "Home",
          currency: "USD",
          products: 1,
          itemsSold: 2,
          netSales: 4500,
          orders: 1,
        },
      ],
      nextCursor: "1",
    },
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Category sales report route has no component");
  }
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });

  render(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(CmsAuthProvider, {
        initialSession: session,
        // oxlint-disable-next-line react/no-children-prop
        children: createElement(Screen),
      }),
    }),
  );

  expect(screen.getByRole("heading", { name: "Category sales report" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Compare categories" })).toBeTruthy();
  expect(screen.getByRole("searchbox", { name: "Category name" })).toBeTruthy();
  expect(screen.getByRole("checkbox", { name: "Home" })).toHaveProperty("checked", true);
  expect(screen.getByRole("checkbox", { name: "Ceramics" })).toHaveProperty("checked", false);
  const pickerForm = screen
    .getByRole("button", { name: "Apply category comparison" })
    .closest("form");
  if (!pickerForm) {
    throw new Error("Category comparison picker form was not rendered");
  }
  expect(new FormData(pickerForm).getAll("compareIds")).toEqual(["category-home"]);
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Compare with" }).value).toBe(
    "previous_year",
  );
  expect(screen.getByRole("table", { name: "Product category sales by currency" })).toBeTruthy();
  expect(
    screen.getByRole("table", { name: "Whole-store period comparison by currency" }),
  ).toBeTruthy();
  expect(screen.getByText(/2025-12-20 through 2025-12-20/)).toBeTruthy();
  expect(screen.getAllByText("2 vs 1").length).toBeGreaterThan(0);
  expect(screen.getByText("EUR")).toBeTruthy();
  expect(screen.getAllByText("0 vs 1").length).toBe(2);
  expect(screen.getByRole("alert").textContent).toContain(
    "Period comparison totals may be incomplete",
  );
  expect(screen.getByText(/Percentage changes are hidden/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "Ceramics" }).getAttribute("href")).toContain(
    "categoryId=category-ceramics",
  );
  const productCountLink = screen.getByRole("link", {
    name: "View category sales for Ceramics (1 product)",
  });
  const productCountUrl = new URL(
    productCountLink.getAttribute("href") ?? "",
    "https://store.example.test",
  );
  expect(productCountUrl.pathname).toBe("/admin/category-sales-report");
  expect(productCountUrl.searchParams.get("categoryId")).toBe("category-ceramics");
  expect(productCountUrl.searchParams.get("startDate")).toBe("2026-12-20");
  expect(productCountUrl.searchParams.get("endDate")).toBe("2026-12-20");
  expect(productCountUrl.searchParams.get("q")).toBe("Ceramics");
  expect(productCountUrl.searchParams.get("compareTo")).toBe("previous_year");
  expect(JSON.parse(productCountUrl.searchParams.get("compareIds") ?? "[]")).toEqual([
    "category-home",
  ]);
  expect(productCountUrl.searchParams.get("sortBy")).toBe("netSales");
  expect(productCountUrl.searchParams.get("direction")).toBe("desc");
  expect(productCountUrl.searchParams.get("pageSize")).toBe("25");
  const pluralProductCountLink = screen.getByRole("link", {
    name: "View category sales for Home (2 products)",
  });
  expect(pluralProductCountLink.getAttribute("href")).toContain("categoryId=category-home");
  expect(screen.getByRole("link", { name: "Sort by Products" }).getAttribute("href")).toContain(
    "sortBy=products",
  );
  expect(
    screen.getByRole("table", { name: "Selected category comparison by currency" }),
  ).toBeTruthy();
  expect(
    screen.getByRole("table", { name: "Category period comparison by currency" }),
  ).toBeTruthy();
  expect(screen.getAllByText("2 vs 1").length).toBeGreaterThan(0);
  const addCeramics = screen.getByRole("link", { name: "Add Ceramics to comparison" });
  const addUrl = new URL(addCeramics.getAttribute("href") ?? "", "https://store.example.test");
  expect(JSON.parse(addUrl.searchParams.get("compareIds") ?? "[]")).toEqual([
    "category-home",
    "category-ceramics",
  ]);
  expect(addUrl.searchParams.get("q")).toBe("Ceramics");
  expect(addUrl.searchParams.get("categoryId")).toBe("category-ceramics");
  expect(addUrl.searchParams.get("cursor")).toBe("7");
  expect(addUrl.searchParams.get("sortBy")).toBe("netSales");
  expect(addUrl.searchParams.get("compareTo")).toBe("previous_year");
  const clearUrl = new URL(
    screen.getByRole("link", { name: "Clear category comparison" }).getAttribute("href") ?? "",
    "https://store.example.test",
  );
  expect(clearUrl.searchParams.has("compareIds")).toBe(false);
  expect(clearUrl.searchParams.get("categoryId")).toBe("category-ceramics");
  expect(clearUrl.searchParams.get("cursor")).toBe("7");
  expect(screen.getByText(/Category rows can sum above these totals/)).toBeTruthy();
  const nextPageUrl = new URL(
    screen.getByRole("link", { name: "Next page" }).getAttribute("href") ?? "",
    "https://store.example.test",
  );
  expect(nextPageUrl.searchParams.get("cursor")).toBe("1");
  expect(JSON.parse(nextPageUrl.searchParams.get("compareIds") ?? "[]")).toEqual(["category-home"]);
  const pickerPageUrl = new URL(
    screen.getByRole("link", { name: "More matching categories" }).getAttribute("href") ?? "",
    "https://store.example.test",
  );
  expect(pickerPageUrl.searchParams.get("categoryPickerCursor")).toBe("50");
  expect(pickerPageUrl.searchParams.has("categorySearch")).toBe(false);
  expect(JSON.parse(pickerPageUrl.searchParams.get("compareIds") ?? "[]")).toEqual([
    "category-home",
  ]);
});

it("shows summary trends only for complete comparisons and keeps sales separate by currency", async () => {
  const { Route } = await import("../src/routes/admin.category-sales-report.tsx");
  const session = normalizeSession({
    id: "staff-1",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
    permissions: ["content.read"],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({
    startDate: "2026-12-01",
    endDate: "2026-12-20",
    compareTo: "previous_period",
  });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    reportUnavailable: false,
    categoryPicker: null,
    categoryPickerUnavailable: false,
    periodComparison: {
      compareTo: "previous_period",
      startDate: "2026-12-19",
      endDate: "2026-12-19",
      reportUnavailable: false,
      report: {
        startDate: "2026-12-19",
        endDate: "2026-12-19",
        timeZone: "UTC",
        dateBasis: "order_placement",
        ordersIncluded: 2,
        ordersMissingSalesSnapshot: 0,
        ordersMissingRefundAllocation: 0,
        complete: true,
        totalsByCurrency: [
          { currency: "USD", itemsSold: 4, netSales: 6000, orders: 2 },
          { currency: "EUR", itemsSold: 0, netSales: 0, orders: 0 },
          { currency: "CAD", itemsSold: 0, netSales: 0, orders: 0 },
        ],
        dailyTotalsByCurrency: [
          { date: "2026-12-19", currency: "USD", itemsSold: 4, netSales: 6000, orders: 2 },
          { date: "2026-12-19", currency: "CAD", itemsSold: 0, netSales: 0, orders: 0 },
        ],
        items: [],
        totalItems: 0,
        comparisonItems: [],
        nextCursor: null,
      },
    },
    report: {
      startDate: "2026-12-01",
      endDate: "2026-12-20",
      timeZone: "UTC",
      dateBasis: "order_placement",
      ordersIncluded: 4,
      ordersMissingSalesSnapshot: 0,
      ordersMissingRefundAllocation: 0,
      complete: true,
      totalsByCurrency: [
        { currency: "USD", itemsSold: 5, netSales: 7500, orders: 3 },
        { currency: "EUR", itemsSold: 1, netSales: 1200, orders: 1 },
      ],
      dailyTotalsByCurrency: [
        { date: "2026-12-20", currency: "USD", itemsSold: 5, netSales: 7500, orders: 3 },
        { date: "2026-12-20", currency: "EUR", itemsSold: 1, netSales: 1200, orders: 1 },
      ],
      items: [],
      totalItems: 0,
      comparisonItems: [],
      nextCursor: null,
    },
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Category sales report route has no component");
  }
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });

  render(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(CmsAuthProvider, {
        initialSession: session,
        // oxlint-disable-next-line react/no-children-prop
        children: createElement(Screen),
      }),
    }),
  );

  const summary = screen.getByRole("region", { name: "Category sales summary" });
  expect(summary.textContent).toContain("Items sold");
  expect(summary.textContent).toContain("6");
  expect(summary.textContent).toContain("4");
  expect(summary.textContent).toContain("50%");
  expect(summary.textContent).toContain("Net sales (EUR)");
  expect(summary.textContent).toContain("Net sales (USD)");
  expect(screen.getByText("New in current period")).toBeTruthy();
  expect(screen.queryByText(/Percentage changes are hidden/)).toBeNull();
  const chart = screen.getByRole("region", { name: "Category sales trends" });
  expect(chart.textContent).toContain("Whole-store totals");
  expect(screen.getByRole("radio", { name: "Items sold" })).toHaveProperty("checked", true);
  expect(screen.getByRole("img", { name: /Items sold by day/ })).toBeTruthy();
  fireEvent.change(screen.getByRole("combobox", { name: "Chart interval" }), {
    target: { value: "week" },
  });
  expect(screen.getByRole("img", { name: /Items sold by week/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "Net sales" }));
  expect(
    screen.getByRole<HTMLSelectElement>("combobox", { name: "Net sales currency" }).value,
  ).toBe("EUR");
  expect(screen.getByRole("img", { name: /Net sales by week/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "Bar" }));
  expect(screen.getByRole("radio", { name: "Bar" })).toHaveProperty("checked", true);
  expect(chart.querySelector("rect.cms-commerce-chart-bar--current")).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: "Comparison period" }));
  expect(chart.querySelector("rect.cms-commerce-chart-bar--comparison")).toBeNull();
});

it("shows a safe unavailable state when the staff category report fails", async () => {
  const { Route } = await import("../src/routes/admin.category-sales-report.tsx");
  const session = normalizeSession({
    id: "staff-1",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
    permissions: ["content.read"],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({});
  vi.spyOn(Route, "useLoaderData").mockReturnValue({ report: null, reportUnavailable: true });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Category sales report route has no component");
  }
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });

  render(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(CmsAuthProvider, {
        initialSession: session,
        // oxlint-disable-next-line react/no-children-prop
        children: createElement(Screen),
      }),
    }),
  );

  expect(screen.getByRole("alert").textContent).toContain("Category sales report is unavailable");
});

it("exports the active category filters and explains the CSV row cap", async () => {
  const { Route } = await import("../src/routes/admin.category-sales-report.tsx");
  const session = normalizeSession({
    id: "staff-1",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
    permissions: ["content.read"],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({
    startDate: "2026-12-20",
    endDate: "2026-12-21",
    q: "Home",
    categoryId: "category-home",
    sortBy: "netSales",
    direction: "asc",
  });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    reportUnavailable: false,
    periodComparison: null,
    categoryPicker: null,
    categoryPickerUnavailable: false,
    report: {
      startDate: "2026-12-20",
      endDate: "2026-12-21",
      timeZone: "UTC",
      dateBasis: "order_placement",
      ordersIncluded: 1,
      ordersMissingSalesSnapshot: 0,
      ordersMissingRefundAllocation: 0,
      complete: true,
      totalsByCurrency: [{ currency: "USD", itemsSold: 1, netSales: 2500, orders: 1 }],
      items: [],
      totalItems: 0,
      comparisonItems: [],
      nextCursor: null,
    },
  });
  const fetchMock = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(
      new Response(
        JSON.stringify({ result: { status: "limit_exceeded", rowCount: 5001, rowLimit: 5000 } }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Category sales report route has no component");
  }
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });

  render(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(CmsAuthProvider, {
        initialSession: session,
        // oxlint-disable-next-line react/no-children-prop
        children: createElement(Screen),
      }),
    }),
  );

  fireEvent.click(screen.getByRole("button", { name: "Download category sales CSV" }));
  expect(await screen.findByText(/filtered report has 5001 rows/)).toBeTruthy();
  expect(screen.getByText(/every matching category row across report pages/)).toBeTruthy();
  const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
  expect(requestUrl.pathname).toBe("/api/cms/v1/ops/tancommerceExportCategorySalesReportCsv");
  expect(JSON.parse(requestUrl.searchParams.get("input") ?? "{}") as unknown).toEqual({
    startDate: "2026-12-20",
    endDate: "2026-12-21",
    search: "Home",
    categoryId: "category-home",
    sortBy: "netSales",
    direction: "asc",
  });
  expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
    cache: "no-store",
    credentials: "same-origin",
  });
});

it("queues a multi-page category CSV with its current filters and exposes the private job status", async () => {
  const { Route } = await import("../src/routes/admin.category-sales-report.tsx");
  const session = normalizeSession({
    id: "staff-1",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
    permissions: ["content.read"],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({
    startDate: "2026-12-20",
    endDate: "2026-12-21",
    q: "Glaze",
    categoryId: "category-ceramics",
    pageSize: "10",
    sortBy: "netSales",
  });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    reportUnavailable: false,
    periodComparison: null,
    categoryPicker: null,
    categoryPickerUnavailable: false,
    report: {
      startDate: "2026-12-20",
      endDate: "2026-12-21",
      timeZone: "UTC",
      dateBasis: "order_placement",
      ordersIncluded: 11,
      ordersMissingSalesSnapshot: 0,
      ordersMissingRefundAllocation: 0,
      complete: true,
      totalsByCurrency: [{ currency: "USD", itemsSold: 11, netSales: 27_500, orders: 11 }],
      items: [],
      totalItems: 11,
      comparisonItems: [],
      nextCursor: "10",
    },
  });
  const jobId = "5ef13c11-e986-45ac-8f55-bce356b2e258";
  const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(JSON.stringify({ result: { status: "queued", jobId } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Category sales report route has no component");
  }
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });

  render(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(CmsAuthProvider, {
        initialSession: session,
        // oxlint-disable-next-line react/no-children-prop
        children: createElement(Screen),
      }),
    }),
  );

  fireEvent.click(screen.getByRole("button", { name: "Download category sales CSV" }));
  expect(
    await screen.findByText(/This report spans multiple pages\. The export is queued/),
  ).toBeTruthy();
  expect(screen.getByRole("region", { name: "Category sales CSV export" })).toBeTruthy();
  const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
  expect(requestUrl.pathname).toBe(
    "/api/cms/v1/ops/tancommerceRequestCategorySalesReportCsvExport",
  );
  const requestBody = z
    .record(z.string(), z.unknown())
    .parse(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body ?? "{}")));
  expect(requestBody).toMatchObject({
    startDate: "2026-12-20",
    endDate: "2026-12-21",
    search: "Glaze",
    categoryId: "category-ceramics",
    sortBy: "netSales",
    direction: "desc",
  });
  expect(requestBody["requestId"]).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
    method: "POST",
    cache: "no-store",
    credentials: "same-origin",
  });
  expect(window.location.search).toContain(`exportJob=${jobId}`);
});

it("downloads a ready category CSV through the authenticated job operation", async () => {
  const { Route } = await import("../src/routes/admin.category-sales-report.tsx");
  const session = normalizeSession({
    id: "staff-1",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
    permissions: ["content.read"],
  });
  const jobId = "892451f7-2a54-4e04-8e79-77ec2fdb5164";
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({ exportJob: jobId });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    reportUnavailable: true,
    report: null,
    periodComparison: null,
    categoryPicker: null,
    categoryPickerUnavailable: false,
    exportJobStatus: {
      status: "ready",
      mailStatus: "sent",
      fileName: "categories.csv",
      rowCount: 2,
      complete: false,
    },
    exportJobUnavailable: false,
  });
  const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(
      JSON.stringify({
        result: { status: "ready", fileName: "categories.csv", csv: "category\r\nMugs\r\n" },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    ),
  );
  const createObjectUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:category-sales");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  const anchorClick = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(() => undefined);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Category sales report route has no component");
  }
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });

  render(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(CmsAuthProvider, {
        initialSession: session,
        // oxlint-disable-next-line react/no-children-prop
        children: createElement(Screen),
      }),
    }),
  );

  expect(
    screen.getByText("The CSV is ready to download. The report is marked incomplete."),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Download ready CSV" }));
  expect(
    await screen.findByText(
      "Downloaded the queued category sales CSV. The report is marked incomplete.",
    ),
  ).toBeTruthy();
  const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
  expect(requestUrl.pathname).toBe(
    "/api/cms/v1/ops/tancommerceDownloadCategorySalesReportCsvExport",
  );
  expect(JSON.parse(requestUrl.searchParams.get("input") ?? "{}")).toEqual({ jobId });
  expect(createObjectUrl).toHaveBeenCalled();
  expect(anchorClick).toHaveBeenCalled();
});

it("shows configurable category report pages and preserves filters in previous-page links", async () => {
  const { Route } = await import("../src/routes/admin.category-sales-report.tsx");
  const session = normalizeSession({
    id: "staff-1",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
    permissions: ["content.read"],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({
    startDate: "2026-12-20",
    endDate: "2026-12-21",
    q: "Home",
    page: 2,
    pageSize: "50",
    sortBy: "netSales",
    direction: "asc",
  });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    reportUnavailable: false,
    periodComparison: null,
    categoryPicker: null,
    categoryPickerUnavailable: false,
    report: {
      startDate: "2026-12-20",
      endDate: "2026-12-21",
      timeZone: "UTC",
      dateBasis: "order_placement",
      ordersIncluded: 60,
      ordersMissingSalesSnapshot: 0,
      ordersMissingRefundAllocation: 0,
      complete: true,
      totalsByCurrency: [{ currency: "USD", itemsSold: 60, netSales: 150_000, orders: 60 }],
      items: Array.from({ length: 10 }, (_, index) => ({
        categoryId: `category-${index + 50}`,
        categoryName: `Category ${index + 50}`,
        currency: "USD",
        products: 1,
        itemsSold: 1,
        netSales: 2500,
        orders: 1,
      })),
      totalItems: 60,
      comparisonItems: [],
      nextCursor: null,
    },
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Category sales report route has no component");
  }
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });

  render(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(CmsAuthProvider, {
        initialSession: session,
        // oxlint-disable-next-line react/no-children-prop
        children: createElement(Screen),
      }),
    }),
  );

  expect(screen.getByLabelText<HTMLSelectElement>("Rows per page").value).toBe("50");
  expect(screen.getByText(/Page 2 of 2\. Showing 51 to 60 of 60 rows/)).toBeTruthy();
  const pageNumber = screen.getByLabelText<HTMLInputElement>("Go to page");
  expect(pageNumber.value).toBe("2");
  expect(pageNumber.max).toBe("2");
  const previousUrl = new URL(
    screen.getByRole<HTMLAnchorElement>("link", { name: "Previous page" }).href,
  );
  expect(previousUrl.searchParams.get("cursor")).toBe("0");
  expect(previousUrl.searchParams.get("pageSize")).toBe("50");
  expect(previousUrl.searchParams.get("q")).toBe("Home");
  expect(screen.getByText("Next page").getAttribute("aria-disabled")).toBe("true");
});

it("explains an out-of-range category report page and links back to the last valid page", async () => {
  const { Route } = await import("../src/routes/admin.category-sales-report.tsx");
  const session = normalizeSession({
    id: "staff-1",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
    permissions: ["content.read"],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({
    startDate: "2026-12-20",
    endDate: "2026-12-21",
    page: 3,
    pageSize: "10",
    sortBy: "category",
    direction: "asc",
  });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    reportUnavailable: false,
    periodComparison: null,
    categoryPicker: null,
    categoryPickerUnavailable: false,
    report: {
      startDate: "2026-12-20",
      endDate: "2026-12-21",
      timeZone: "UTC",
      dateBasis: "order_placement",
      ordersIncluded: 11,
      ordersMissingSalesSnapshot: 0,
      ordersMissingRefundAllocation: 0,
      complete: true,
      totalsByCurrency: [{ currency: "USD", itemsSold: 11, netSales: 27_500, orders: 11 }],
      items: [],
      totalItems: 11,
      comparisonItems: [],
      nextCursor: null,
    },
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Category sales report route has no component");
  }
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });

  render(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(CmsAuthProvider, {
        initialSession: session,
        // oxlint-disable-next-line react/no-children-prop
        children: createElement(Screen),
      }),
    }),
  );

  expect(screen.getByRole("alert").textContent).toContain(
    "Page 3 is beyond the 2 available report pages",
  );
  expect(screen.queryByText("No product categories match this report and search.")).toBeNull();
  expect(screen.getByText(/No rows shown\. 11 matching rows/)).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>("Go to page").max).toBe("2");
  expect(
    screen.getByRole("search").querySelector<HTMLInputElement>('input[name="page"]')?.value,
  ).toBe("2");
  const previousUrl = new URL(
    screen.getByRole<HTMLAnchorElement>("link", { name: "Previous page" }).href,
  );
  expect(previousUrl.searchParams.get("cursor")).toBe("10");
});

it("keeps current category data visible when the prior-period comparison fails", async () => {
  const { Route } = await import("../src/routes/admin.category-sales-report.tsx");
  const session = normalizeSession({
    id: "staff-1",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
    permissions: ["content.read"],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({
    startDate: "2026-12-20",
    endDate: "2026-12-20",
    compareTo: "previous_period",
  });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    reportUnavailable: false,
    periodComparison: {
      compareTo: "previous_period",
      startDate: "2026-12-19",
      endDate: "2026-12-19",
      reportUnavailable: true,
      report: null,
    },
    report: {
      startDate: "2026-12-20",
      endDate: "2026-12-20",
      timeZone: "UTC",
      dateBasis: "order_placement",
      ordersIncluded: 0,
      ordersMissingSalesSnapshot: 0,
      ordersMissingRefundAllocation: 0,
      complete: true,
      totalsByCurrency: [],
      items: [],
      totalItems: 0,
      comparisonItems: [],
      nextCursor: null,
    },
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Category sales report route has no component");
  }
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });

  render(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(CmsAuthProvider, {
        initialSession: session,
        // oxlint-disable-next-line react/no-children-prop
        children: createElement(Screen),
      }),
    }),
  );

  expect(screen.getByRole("table", { name: "Product category sales by currency" })).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toContain(
    "previous-period comparison is unavailable",
  );
});

it("shows prior-period sales when a filtered category has no current-period row", async () => {
  const { Route } = await import("../src/routes/admin.category-sales-report.tsx");
  const session = normalizeSession({
    id: "staff-1",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
    permissions: ["content.read"],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({
    startDate: "2026-12-20",
    endDate: "2026-12-20",
    compareTo: "previous_period",
    categoryId: "category-home",
  });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    reportUnavailable: false,
    periodComparison: {
      compareTo: "previous_period",
      startDate: "2026-12-19",
      endDate: "2026-12-19",
      reportUnavailable: false,
      report: {
        startDate: "2026-12-19",
        endDate: "2026-12-19",
        timeZone: "UTC",
        dateBasis: "order_placement",
        ordersIncluded: 1,
        ordersMissingSalesSnapshot: 0,
        ordersMissingRefundAllocation: 0,
        complete: true,
        totalsByCurrency: [{ currency: "USD", itemsSold: 1, netSales: 1500, orders: 1 }],
        items: [],
        totalItems: 0,
        comparisonItems: [
          {
            categoryId: "category-home",
            categoryName: "Home",
            currency: "USD",
            products: 1,
            itemsSold: 1,
            netSales: 1500,
            orders: 1,
          },
        ],
        nextCursor: null,
      },
    },
    report: {
      startDate: "2026-12-20",
      endDate: "2026-12-20",
      timeZone: "UTC",
      dateBasis: "order_placement",
      ordersIncluded: 0,
      ordersMissingSalesSnapshot: 0,
      ordersMissingRefundAllocation: 0,
      complete: true,
      totalsByCurrency: [],
      items: [],
      totalItems: 0,
      comparisonItems: [],
      nextCursor: null,
    },
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Category sales report route has no component");
  }
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });

  render(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(CmsAuthProvider, {
        initialSession: session,
        // oxlint-disable-next-line react/no-children-prop
        children: createElement(Screen),
      }),
    }),
  );

  expect(
    screen.getByRole("table", { name: "Category period comparison by currency" }),
  ).toBeTruthy();
  expect(screen.getAllByText("0 vs 1").length).toBeGreaterThan(0);
});
