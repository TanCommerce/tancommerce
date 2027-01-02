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
import { z } from "zod";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import "./checkout-host-fixture.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("shows product sales rows, completeness, and sorting in the CMS admin shell", async () => {
  const { Route } = await import("../src/routes/admin.product-sales-report.tsx");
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
    datePreset: "month_to_date",
    compareTo: "previous_year",
    productId: "widget",
    q: "Widget",
    sortBy: "netSales",
  });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    reportUnavailable: false,
    report: {
      startDate: "2026-12-20",
      endDate: "2026-12-20",
      timeZone: "UTC",
      dateBasis: "order_placement",
      refundAttribution: "refund_event_date",
      groupBy: "variant",
      ordersIncluded: 2,
      ordersMissingSalesSnapshot: 1,
      ordersMissingRefundAllocation: 0,
      complete: false,
      totalItems: 1,
      totalsByCurrency: [{ currency: "USD", itemsSold: 2, netSales: 4500, orders: 1 }],
      items: [
        {
          variantId: "widget-blue",
          productId: "widget",
          productTitle: "Widget",
          sku: "WIDGET-BLUE",
          stockState: "tracked",
          stockQuantity: 4,
          stockStatus: "in_stock",
          categories: [
            { categoryId: "category/drinkware?season=holiday", categoryName: "Drinkware" },
            { categoryId: "category-drinkware-2", categoryName: "Drinkware" },
          ],
          currency: "USD",
          itemsSold: 2,
          netSales: 4500,
          orders: 1,
        },
        {
          variantId: "untracked-red",
          productId: "untracked-product",
          productTitle: "Untracked product",
          sku: null,
          stockState: "untracked",
          stockQuantity: null,
          stockStatus: "on_backorder",
          categories: [],
          currency: "USD",
          itemsSold: 1,
          netSales: 900,
          orders: 1,
        },
      ],
      nextCursor: null,
    },
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Product sales report route has no component");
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

  expect(screen.getByRole("heading", { name: "Product sales report" })).toBeTruthy();
  expect(screen.getByRole("table", { name: "Product variant sales by currency" })).toBeTruthy();
  expect(screen.getByText("WIDGET-BLUE")).toBeTruthy();
  expect(screen.getByText("In stock")).toBeTruthy();
  expect(screen.getByText("On backorder")).toBeTruthy();
  expect(screen.getByText("4")).toBeTruthy();
  expect(screen.getByText("Not tracked")).toBeTruthy();
  const categoryLinks = screen.getAllByRole("link", { name: "Drinkware" });
  expect(categoryLinks).toHaveLength(2);
  for (const categoryLink of categoryLinks) {
    expect(categoryLink.getAttribute("href")).toContain("/admin/category-sales-report?");
    const categoryUrl = new URL(
      categoryLink.getAttribute("href") ?? "",
      "https://cms.example.test",
    );
    expect(categoryUrl.searchParams.get("startDate")).toBe("2026-12-20");
    expect(categoryUrl.searchParams.get("endDate")).toBe("2026-12-20");
    expect(categoryUrl.searchParams.get("datePreset")).toBe("month_to_date");
    expect(categoryUrl.searchParams.get("compareTo")).toBe("previous_year");
  }
  expect(
    categoryLinks.map((categoryLink) =>
      new URL(categoryLink.getAttribute("href") ?? "", "https://cms.example.test").searchParams.get(
        "categoryId",
      ),
    ),
  ).toEqual(["category/drinkware?season=holiday", "category-drinkware-2"]);
  const widgetDetailsLink = screen.getByRole("link", { name: "View sales details for Widget" });
  const widgetDetailsUrl = new URL(
    widgetDetailsLink.getAttribute("href") ?? "",
    "https://cms.example.test",
  );
  expect(widgetDetailsUrl.searchParams.get("startDate")).toBe("2026-12-20");
  expect(widgetDetailsUrl.searchParams.get("endDate")).toBe("2026-12-20");
  expect(widgetDetailsUrl.searchParams.get("productId")).toBe("widget");
  expect(widgetDetailsUrl.searchParams.get("datePreset")).toBe("month_to_date");
  expect(widgetDetailsUrl.searchParams.get("compareTo")).toBe("previous_year");
  expect(widgetDetailsUrl.searchParams.get("groupBy")).toBeNull();
  expect(screen.getByRole("alert").textContent).toContain("1 order is missing");
  expect(screen.getByRole("link", { name: "Sort by Units sold" }).getAttribute("href")).toContain(
    "sortBy=itemsSold",
  );
  expect(screen.getByText(/Product rows are filtered to product ID widget/)).toBeTruthy();
  expect(
    screen.getByText(/not narrowed by the exact product filter or product search/),
  ).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "Clear exact product filter" }).getAttribute("href"),
  ).not.toContain("productId=widget");
  expect(screen.getByRole("link", { name: "Sort by Units sold" }).getAttribute("href")).toContain(
    "productId=widget",
  );
  expect(screen.getByText(/Refunds still use the original order placement date/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Download product sales CSV" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Product totals" }).getAttribute("href")).toContain(
    "groupBy=product",
  );
});

it("lets staff change product report page size and jump between filtered pages", async () => {
  const { Route } = await import("../src/routes/admin.product-sales-report.tsx");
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
    datePreset: "month_to_date",
    compareTo: "previous_year",
    groupBy: "product",
    page: 3,
    pageSize: "50",
    productId: "mug-parent",
    q: "Mug",
    categoryIds: JSON.stringify(["drinkware"]),
    categoryMatch: "any",
    compareIds: ["mug-parent", "kettle"],
    sortBy: "netSales",
    direction: "asc",
  });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    reportUnavailable: false,
    productPicker: null,
    productPickerUnavailable: false,
    categoryPicker: null,
    categoryPickerUnavailable: false,
    periodComparison: null,
    report: {
      startDate: "2026-12-01",
      endDate: "2026-12-20",
      timeZone: "UTC",
      dateBasis: "order_placement",
      refundAttribution: "refund_event_date",
      groupBy: "product",
      ordersIncluded: 200,
      ordersMissingSalesSnapshot: 0,
      ordersMissingRefundAllocation: 0,
      complete: true,
      totalItems: 253,
      totalsByCurrency: [{ currency: "USD", itemsSold: 250, netSales: 250_000, orders: 200 }],
      items: Array.from({ length: 50 }, (_, index) => ({
        productId: `product-${index}`,
        productTitle: `Product ${index}`,
        categories: [],
        currency: "USD",
        variationsSold: 1,
        itemsSold: 5,
        netSales: 5000,
        orders: 4,
      })),
      comparisonItems: [],
      nextCursor: "150",
    },
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Product sales report route has no component");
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

  const pageSize = screen.getByLabelText<HTMLSelectElement>("Rows per page");
  expect(pageSize.value).toBe("50");
  expect([...pageSize.options].map(({ value }) => value)).toEqual(["10", "25", "50", "100"]);
  expect(screen.getByText(/Page 3 of 6\. Showing 101 to 150 of 253 rows\./)).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>("Go to page").value).toBe("3");
  expect(screen.getByLabelText<HTMLInputElement>("Go to page").max).toBe("6");

  for (const [name, page] of [
    ["Previous page", "2"],
    ["Next page", "4"],
  ] as const) {
    const url = new URL(
      screen.getByRole("link", { name }).getAttribute("href") ?? "",
      "https://cms.example.test",
    );
    expect(url.searchParams.get("page")).toBe(page);
    expect(url.searchParams.get("pageSize")).toBe("50");
    expect(url.searchParams.get("productId")).toBe("mug-parent");
    expect(url.searchParams.get("q")).toBe("Mug");
    expect(url.searchParams.get("compareIds")).toBe(JSON.stringify(["mug-parent", "kettle"]));
    expect(url.searchParams.get("categoryIds")).toBe(JSON.stringify(["drinkware"]));
    expect(url.searchParams.get("categoryMatch")).toBe("any");
    expect(url.searchParams.get("sortBy")).toBe("netSales");
    expect(url.searchParams.get("direction")).toBe("asc");
  }

  const reportForm = screen.getByRole<HTMLFormElement>("search");
  expect(new FormData(reportForm).get("pageSize")).toBe("50");
  expect(new FormData(reportForm).get("page")).toBe("1");

  const pageForm = screen.getByRole<HTMLFormElement>("form", {
    name: "Go to product report page",
  });
  const pageFormData = new FormData(pageForm);
  expect(pageFormData.get("pageSize")).toBe("50");
  expect(pageFormData.get("startDate")).toBe("2026-12-01");
  expect(pageFormData.get("endDate")).toBe("2026-12-20");
  expect(pageFormData.get("datePreset")).toBe("month_to_date");
  expect(pageFormData.get("compareTo")).toBe("previous_year");
  expect(pageFormData.get("groupBy")).toBe("product");
  expect(pageFormData.get("productId")).toBe("mug-parent");
  expect(pageFormData.get("q")).toBe("Mug");
  expect(pageFormData.get("categoryIds")).toBe(JSON.stringify(["drinkware"]));
  expect(pageFormData.get("categoryMatch")).toBe("any");
  expect(pageFormData.get("compareIds")).toBe(JSON.stringify(["mug-parent", "kettle"]));
  expect(pageFormData.get("sortBy")).toBe("netSales");
  expect(pageFormData.get("direction")).toBe("asc");
});

it("rejects invalid product report page numbers and page sizes", async () => {
  const { Route } = await import("../src/routes/admin.product-sales-report.tsx");
  const validateSearch = Route.options.validateSearch;
  if (!validateSearch || typeof validateSearch !== "object" || !("safeParse" in validateSearch)) {
    throw new Error("Product sales report route has no Zod search validator");
  }

  for (const page of ["0", "-1", "1.5", "100001"]) {
    expect(validateSearch.safeParse({ page, pageSize: "25" }).success).toBe(false);
  }
  for (const pageSize of ["0", "20", "101"]) {
    expect(validateSearch.safeParse({ page: "1", pageSize }).success).toBe(false);
  }
  expect(validateSearch.safeParse({ page: "100000", pageSize: "100" }).success).toBe(true);
  const wideCategoryIds = JSON.stringify(
    Array.from({ length: 21 }, (_, index) => `category-${index}`),
  );
  expect(validateSearch.safeParse({ categoryIds: wideCategoryIds }).success).toBe(true);
});

it("returns an out-of-range product report page to the last valid page", async () => {
  const { Route } = await import("../src/routes/admin.product-sales-report.tsx");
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
    page: 20,
    pageSize: "50",
  });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    reportUnavailable: false,
    productPicker: null,
    productPickerUnavailable: false,
    categoryPicker: null,
    categoryPickerUnavailable: false,
    periodComparison: null,
    report: {
      startDate: "2026-12-01",
      endDate: "2026-12-20",
      timeZone: "UTC",
      dateBasis: "order_placement",
      refundAttribution: "refund_event_date",
      groupBy: "variant",
      ordersIncluded: 2,
      ordersMissingSalesSnapshot: 0,
      ordersMissingRefundAllocation: 0,
      complete: true,
      totalItems: 253,
      totalsByCurrency: [{ currency: "USD", itemsSold: 250, netSales: 250_000, orders: 2 }],
      items: [],
      comparisonItems: [],
      nextCursor: null,
    },
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Product sales report route has no component");
  }
  const sessionRouter = createRouter({
    routeTree: createRootRoute(),
    history: createMemoryHistory(),
  });

  render(
    createElement(RouterContextProvider, {
      router: sessionRouter,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(CmsAuthProvider, {
        initialSession: session,
        // oxlint-disable-next-line react/no-children-prop
        children: createElement(Screen),
      }),
    }),
  );

  expect(screen.getByText("Page 20 of 6. No rows shown. 253 matching rows.")).toBeTruthy();
  const previousPage = new URL(
    screen.getByRole("link", { name: "Previous page" }).getAttribute("href") ?? "",
    "https://cms.example.test",
  );
  expect(previousPage.searchParams.get("page")).toBe("6");
  expect(previousPage.searchParams.get("pageSize")).toBe("50");
  expect(screen.getByText("Next page").getAttribute("aria-disabled")).toBe("true");
});

it("defaults the report date range to month to date and exposes the WooCommerce presets", async () => {
  const { Route } = await import("../src/routes/admin.product-sales-report.tsx");
  const session = normalizeSession({
    id: "staff-1",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
    permissions: ["content.read"],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({});
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    reportUnavailable: false,
    report: {
      startDate: "2026-12-01",
      endDate: "2026-12-22",
      timeZone: "America/New_York",
      dateBasis: "order_placement",
      refundAttribution: "refund_event_date",
      groupBy: "variant",
      ordersIncluded: 0,
      ordersMissingSalesSnapshot: 0,
      ordersMissingRefundAllocation: 0,
      complete: true,
      totalItems: 0,
      totalsByCurrency: [],
      items: [],
      nextCursor: null,
    },
    productPicker: null,
    productPickerUnavailable: false,
    categoryPicker: null,
    categoryPickerUnavailable: false,
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Product sales report route has no component");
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

  const datePreset = screen.getByLabelText<HTMLSelectElement>("Date range");
  expect(datePreset.value).toBe("month_to_date");
  expect(within(datePreset).getAllByRole("option")).toHaveLength(11);
  expect(screen.getByLabelText<HTMLInputElement>("From date").value).toBe("2026-12-01");
  expect(screen.getByLabelText<HTMLInputElement>("Through date").value).toBe("2026-12-22");
  expect(
    screen.getByText(/Week to date and last week use the store's configured first day/),
  ).toBeTruthy();
});

it("warns on incomplete comparison data and preserves comparison state in report links", async () => {
  const { Route } = await import("../src/routes/admin.product-sales-report.tsx");
  const session = normalizeSession({
    id: "staff-1",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
    permissions: ["content.read"],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({
    datePreset: "month_to_date",
    compareTo: "previous_period",
  });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    reportUnavailable: false,
    report: {
      startDate: "2026-12-01",
      endDate: "2026-12-22",
      timeZone: "UTC",
      weekStartsOn: 1,
      dateBasis: "order_placement",
      refundAttribution: "refund_event_date",
      groupBy: "variant",
      ordersIncluded: 2,
      ordersMissingSalesSnapshot: 0,
      ordersMissingRefundAllocation: 0,
      complete: true,
      totalItems: 1,
      totalsByCurrency: [{ currency: "USD", itemsSold: 4, netSales: 6000, orders: 2 }],
      dailyTotalsByCurrency: [
        { date: "2026-12-22", currency: "USD", itemsSold: 4, netSales: 6000, orders: 2 },
      ],
      items: [
        {
          variantId: "mug-blue",
          productId: "mug",
          productTitle: "Mug",
          sku: "MUG-BLUE",
          stockState: "tracked",
          stockQuantity: 3,
          stockStatus: "in_stock",
          categories: [],
          currency: "USD",
          itemsSold: 4,
          netSales: 6000,
          orders: 2,
        },
      ],
      nextCursor: null,
    },
    periodComparison: {
      compareTo: "previous_period",
      startDate: "2026-11-01",
      endDate: "2026-11-22",
      reportUnavailable: false,
      report: {
        startDate: "2026-11-01",
        endDate: "2026-11-22",
        timeZone: "UTC",
        weekStartsOn: 1,
        dateBasis: "order_placement",
        refundAttribution: "refund_event_date",
        groupBy: "variant",
        ordersIncluded: 1,
        ordersMissingSalesSnapshot: 1,
        ordersMissingRefundAllocation: 0,
        complete: false,
        totalItems: 0,
        totalsByCurrency: [{ currency: "USD", itemsSold: 2, netSales: 4000, orders: 1 }],
        dailyTotalsByCurrency: [
          { date: "2026-11-22", currency: "USD", itemsSold: 2, netSales: 4000, orders: 1 },
        ],
        items: [],
        nextCursor: null,
      },
    },
    productPicker: null,
    productPickerUnavailable: false,
    categoryPicker: null,
    categoryPickerUnavailable: false,
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Product sales report route has no component");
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

  expect(screen.getByLabelText<HTMLSelectElement>("Compare with").value).toBe("previous_period");
  expect(screen.getByRole("heading", { name: "Period comparison" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Product sales trends" })).toBeTruthy();
  const chartSeries = screen.getByRole("list", { name: "Chart series" });
  expect(within(chartSeries).getByText("Current period")).toBeTruthy();
  expect(within(chartSeries).getByText("Comparison period")).toBeTruthy();
  expect(screen.getByText(/2026-11-01 through 2026-11-22/)).toBeTruthy();
  expect(screen.getByText(/Comparison totals may be incomplete/)).toBeTruthy();
  expect(screen.getByText(/Percentage changes are hidden/)).toBeTruthy();
  const productLink = screen.getByRole("link", { name: "View sales details for Mug" });
  const productUrl = new URL(productLink.getAttribute("href") ?? "", "https://store.example.test");
  expect(productUrl.searchParams.get("datePreset")).toBe("month_to_date");
  expect(productUrl.searchParams.get("compareTo")).toBe("previous_period");
});

it("shows parent-product sales with distinct order and sold-variation counts", async () => {
  const { Route } = await import("../src/routes/admin.product-sales-report.tsx");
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
    groupBy: "product",
    sortBy: "itemsSold",
  });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    reportUnavailable: false,
    report: {
      startDate: "2026-12-20",
      endDate: "2026-12-20",
      timeZone: "UTC",
      dateBasis: "order_placement",
      refundAttribution: "refund_event_date",
      groupBy: "product",
      ordersIncluded: 2,
      ordersMissingSalesSnapshot: 0,
      ordersMissingRefundAllocation: 0,
      complete: true,
      totalItems: 1,
      totalsByCurrency: [{ currency: "USD", itemsSold: 4, netSales: 3500, orders: 2 }],
      items: [
        {
          productId: "mug",
          productTitle: "Mug",
          sku: "MUG-PARENT",
          categories: [{ categoryId: "category-mugs", categoryName: "Mugs" }],
          stockState: "tracked",
          stockQuantity: 10,
          stockStatus: "in_stock",
          currency: "USD",
          variationsSold: 2,
          itemsSold: 4,
          netSales: 3500,
          orders: 2,
        },
        {
          productId: "mug/2?region=uk",
          productTitle: "Mug",
          categories: [],
          currency: "EUR",
          variationsSold: 1,
          itemsSold: 1,
          netSales: 1000,
          orders: 1,
        },
        {
          productId: null,
          productTitle: "Unlinked variants",
          categories: [],
          currency: "USD",
          variationsSold: 1,
          itemsSold: 1,
          netSales: 500,
          orders: 1,
        },
      ],
      nextCursor: null,
    },
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Product sales report route has no component");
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

  const productTable = screen.getByRole("table", { name: "Product sales by currency" });
  expect(within(productTable).getByRole("columnheader", { name: "SKU" })).toBeTruthy();
  expect(within(productTable).getByText("MUG-PARENT")).toBeTruthy();
  expect(
    within(productTable).getByRole("columnheader", { name: "Current stock status" }),
  ).toBeTruthy();
  expect(
    within(productTable).getByRole("columnheader", { name: "Current stock quantity" }),
  ).toBeTruthy();
  expect(within(productTable).getByText("In stock")).toBeTruthy();
  expect(within(productTable).getByText("10")).toBeTruthy();
  expect(screen.getAllByText("No current category")).toHaveLength(2);
  expect(screen.getByRole("link", { name: "Mugs" }).getAttribute("href")).toContain(
    "categoryId=category-mugs",
  );
  const productLinks = screen.getAllByRole("link", { name: "View sales details for Mug" });
  expect(productLinks).toHaveLength(2);
  expect(
    productLinks.map((link) =>
      new URL(link.getAttribute("href") ?? "", "https://cms.example.test").searchParams.get(
        "productId",
      ),
    ),
  ).toEqual(["mug", "mug/2?region=uk"]);
  expect(
    productLinks.map((link) =>
      new URL(link.getAttribute("href") ?? "", "https://cms.example.test").searchParams.get(
        "startDate",
      ),
    ),
  ).toEqual(["2026-12-20", "2026-12-20"]);
  expect(
    screen.queryByRole("link", { name: "View sales details for Unlinked variants" }),
  ).toBeNull();
  expect(
    screen.getByRole("link", { name: "Sort by Variations sold" }).getAttribute("href"),
  ).toContain("sortBy=variationsSold");
  expect(screen.getByRole("link", { name: "Sort by SKU" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Download product sales CSV" })).toBeTruthy();
  expect(screen.queryByText("CSV export is available from the variant details view.")).toBeNull();
});

it("shows selected product comparisons, currency rows, and selected products without sales", async () => {
  const { Route } = await import("../src/routes/admin.product-sales-report.tsx");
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
    groupBy: "product",
    compareIds: ["mug", "no-sales", "off-page"],
    productSearch: "Mug",
    sortBy: "itemsSold",
    direction: "asc",
    cursor: "50",
  });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    reportUnavailable: false,
    productPickerUnavailable: false,
    productPicker: {
      items: [{ id: "mug", name: "Mug" }],
      selected: [
        { id: "mug", name: "Mug" },
        { id: "no-sales", name: "Mug With No Sales" },
        { id: "off-page", name: "Off-page Product" },
      ],
      missingSelectedIds: [],
      nextCursor: null,
    },
    report: {
      startDate: "2026-12-20",
      endDate: "2026-12-20",
      timeZone: "UTC",
      dateBasis: "order_placement",
      refundAttribution: "refund_event_date",
      groupBy: "product",
      ordersIncluded: 2,
      ordersMissingSalesSnapshot: 0,
      ordersMissingRefundAllocation: 0,
      complete: true,
      totalItems: 53,
      totalsByCurrency: [
        { currency: "EUR", itemsSold: 1, netSales: 1000, orders: 1 },
        { currency: "USD", itemsSold: 2, netSales: 2000, orders: 1 },
      ],
      dailyTotalsByProduct: [
        {
          date: "2026-12-20",
          productId: "mug",
          currency: "EUR",
          itemsSold: 1,
          netSales: 1000,
          orders: 1,
        },
        {
          date: "2026-12-20",
          productId: "mug",
          currency: "USD",
          itemsSold: 2,
          netSales: 2000,
          orders: 1,
        },
      ],
      hourlyTotalsByProductSlot: [],
      items: [
        {
          productId: "mug",
          productTitle: "Mug",
          categories: [],
          currency: "USD",
          variationsSold: 1,
          itemsSold: 2,
          netSales: 2000,
          orders: 1,
        },
        {
          productId: "mug",
          productTitle: "Mug",
          categories: [],
          currency: "EUR",
          variationsSold: 1,
          itemsSold: 1,
          netSales: 1000,
          orders: 1,
        },
        {
          productId: "kettle",
          productTitle: "Kettle",
          categories: [],
          currency: "USD",
          variationsSold: 1,
          itemsSold: 1,
          netSales: 500,
          orders: 1,
        },
      ],
      comparisonItems: [
        {
          productId: "mug",
          productTitle: "Mug",
          categories: [],
          currency: "EUR",
          variationsSold: 1,
          itemsSold: 1,
          netSales: 1000,
          orders: 1,
        },
        {
          productId: "mug",
          productTitle: "Mug",
          categories: [],
          currency: "USD",
          variationsSold: 1,
          itemsSold: 2,
          netSales: 2000,
          orders: 1,
        },
        {
          productId: "off-page",
          productTitle: "Off-page Product",
          categories: [],
          currency: "USD",
          variationsSold: 1,
          itemsSold: 1,
          netSales: 500,
          orders: 1,
        },
      ],
      nextCursor: null,
    },
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Product sales report route has no component");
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

  expect(screen.getByRole("heading", { name: "Compare products" })).toBeTruthy();
  const chartSeries = screen.getByRole("list", { name: "Chart series" });
  expect(within(chartSeries).getByText("Mug · Current period")).toBeTruthy();
  expect(within(chartSeries).getByText("Mug With No Sales · Current period")).toBeTruthy();
  expect(within(chartSeries).getByText("Off-page Product · Current period")).toBeTruthy();
  expect(screen.getByRole("img", { name: /Items sold for Mug by day/ })).toBeTruthy();
  expect(screen.getByRole("img", { name: /Items sold for Mug With No Sales by day/ })).toBeTruthy();
  const productSalesTable = screen.getByRole("table", { name: "Product sales by currency" });
  expect(screen.getByRole("table", { name: "Selected product sales by currency" })).toBeTruthy();
  expect(screen.getByText("Mug With No Sales")).toBeTruthy();
  expect(within(productSalesTable).getAllByText("EUR")).toHaveLength(1);
  expect(within(productSalesTable).getAllByText("USD")).toHaveLength(2);
  expect(screen.getByRole("button", { name: "Apply product comparison" })).toBeTruthy();
  const mugCheckbox = screen.getByRole<HTMLInputElement>("checkbox", { name: "Mug" });
  expect(mugCheckbox.checked).toBe(true);
  const comparisonSearch = screen.getByRole<HTMLInputElement>("searchbox", {
    name: "Product name",
  });
  expect(comparisonSearch.value).toBe("Mug");
  const mugRowCheckboxes = within(productSalesTable).getAllByRole<HTMLInputElement>("checkbox", {
    name: "Select Mug for comparison",
  });
  expect(mugRowCheckboxes).toHaveLength(1);
  const kettleCheckbox = within(productSalesTable).getByRole<HTMLInputElement>("checkbox", {
    name: "Select Kettle for comparison",
  });
  expect(kettleCheckbox.checked).toBe(false);
  const tableSelectionForm = screen.getByRole<HTMLFormElement>("form", {
    name: "Select product report rows for comparison",
  });
  const tableSelectionData = new FormData(tableSelectionForm);
  expect(tableSelectionData.get("startDate")).toBe("2026-12-20");
  expect(tableSelectionData.get("endDate")).toBe("2026-12-20");
  expect(tableSelectionData.get("groupBy")).toBe("product");
  expect(tableSelectionData.get("sortBy")).toBe("itemsSold");
  expect(tableSelectionData.get("direction")).toBe("asc");
  expect(tableSelectionData.get("cursor")).toBe("50");
  expect(tableSelectionData.get("productSearch")).toBe("Mug");
  expect(tableSelectionData.getAll("compareIds")).toEqual(["no-sales", "off-page", "mug"]);
  fireEvent.click(mugRowCheckboxes[0]);
  expect(mugRowCheckboxes[0]?.checked).toBe(false);
  fireEvent.click(kettleCheckbox);
  expect(kettleCheckbox.checked).toBe(true);
  expect(new FormData(tableSelectionForm).getAll("compareIds")).toEqual([
    "no-sales",
    "off-page",
    "kettle",
  ]);
});

it("keeps category filters explicit and preserves them across report navigation", async () => {
  const { Route } = await import("../src/routes/admin.product-sales-report.tsx");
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
    groupBy: "product",
    categoryIds: JSON.stringify(["category-a"]),
    categoryMatch: "any",
    categorySearch: "category",
    sortBy: "itemsSold",
  });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    reportUnavailable: false,
    productPicker: {
      items: [],
      selected: [],
      missingSelectedIds: [],
      nextCursor: "product-page-2",
    },
    productPickerUnavailable: false,
    categoryPicker: {
      items: [{ id: "category-b", name: "Category B" }],
      selected: [{ id: "category-a", name: "Category A" }],
      missingSelectedIds: [],
      nextCursor: null,
    },
    categoryPickerUnavailable: false,
    report: {
      startDate: "2026-12-20",
      endDate: "2026-12-20",
      timeZone: "UTC",
      dateBasis: "order_placement",
      refundAttribution: "refund_event_date",
      groupBy: "product",
      ordersIncluded: 2,
      ordersMissingSalesSnapshot: 0,
      ordersMissingRefundAllocation: 0,
      complete: true,
      totalItems: 1,
      totalsByCurrency: [{ currency: "USD", itemsSold: 2, netSales: 2000, orders: 2 }],
      items: [
        {
          productId: "category-product-a",
          productTitle: "Category Product A",
          categories: [{ categoryId: "category-a", categoryName: "Category A" }],
          currency: "USD",
          variationsSold: 1,
          itemsSold: 2,
          netSales: 2000,
          orders: 2,
        },
      ],
      comparisonItems: [],
      nextCursor: null,
    },
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Product sales report route has no component");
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

  const categoryFilterForm = screen.getByRole<HTMLFormElement>("form", {
    name: "Filter product sales by categories",
  });
  const categoryA = within(categoryFilterForm).getByRole<HTMLInputElement>("checkbox", {
    name: "Category A",
  });
  const categoryB = within(categoryFilterForm).getByRole<HTMLInputElement>("checkbox", {
    name: "Category B",
  });
  expect(categoryA.checked).toBe(true);
  expect(categoryB.checked).toBe(false);
  expect(
    within(categoryFilterForm).getByRole<HTMLSelectElement>("combobox", {
      name: "Match selected categories",
    }).value,
  ).toBe("any");
  expect(new FormData(categoryFilterForm).getAll("categoryIds")).toEqual(["category-a"]);
  fireEvent.click(categoryB);
  expect(new FormData(categoryFilterForm).getAll("categoryIds")).toEqual([
    "category-a",
    "category-b",
  ]);

  const variantDetailsUrl = new URL(
    screen.getByRole("link", { name: "Variant details" }).getAttribute("href") ?? "",
    "https://cms.example.test",
  );
  expect(variantDetailsUrl.searchParams.get("categoryIds")).toBe(JSON.stringify(["category-a"]));
  expect(variantDetailsUrl.searchParams.get("categoryMatch")).toBe("any");
  const nextProductPickerUrl = new URL(
    screen.getByRole("link", { name: "More matching products" }).getAttribute("href") ?? "",
    "https://cms.example.test",
  );
  expect(nextProductPickerUrl.searchParams.get("categoryIds")).toBe(JSON.stringify(["category-a"]));
  const clearCategoryUrl = new URL(
    screen.getByRole("link", { name: "Clear category filters" }).getAttribute("href") ?? "",
    "https://cms.example.test",
  );
  expect(clearCategoryUrl.searchParams.has("categoryIds")).toBe(false);
  expect(
    new FormData(
      screen.getByRole("form", { name: "Select product report rows for comparison" }),
    ).get("categoryIds"),
  ).toBe(JSON.stringify(["category-a"]));
});

it("exports the active product-report filters across all pages and explains the CSV row cap", async () => {
  const { Route } = await import("../src/routes/admin.product-sales-report.tsx");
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
    productId: "widget",
    q: "Widget",
    groupBy: "product",
    categoryIds: JSON.stringify(["drinkware"]),
    categoryMatch: "any",
    page: 3,
    pageSize: "50",
    sortBy: "netSales",
    direction: "asc",
  });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    reportUnavailable: false,
    report: {
      startDate: "2026-12-20",
      endDate: "2026-12-21",
      timeZone: "UTC",
      dateBasis: "order_placement",
      refundAttribution: "refund_event_date",
      groupBy: "product",
      ordersIncluded: 1,
      ordersMissingSalesSnapshot: 0,
      ordersMissingRefundAllocation: 0,
      complete: true,
      totalItems: 0,
      totalsByCurrency: [],
      items: [],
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
    throw new Error("Product sales report route has no component");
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

  fireEvent.click(screen.getByRole("button", { name: "Download product sales CSV" }));
  expect(await screen.findByText(/filtered report has 5001 rows/)).toBeTruthy();
  const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
  expect(requestUrl.pathname).toBe("/api/cms/v1/ops/tancommerceExportProductSalesReportCsv");
  expect(JSON.parse(requestUrl.searchParams.get("input") ?? "{}") as unknown).toEqual({
    startDate: "2026-12-20",
    endDate: "2026-12-21",
    groupBy: "product",
    productId: "widget",
    search: "Widget",
    categoryIds: ["drinkware"],
    categoryMatch: "any",
    sortBy: "netSales",
    direction: "asc",
  });
  expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
    cache: "no-store",
    credentials: "same-origin",
  });
});

it("queues multi-page CSV exports and retains the active report filters in the job URL", async () => {
  const { Route } = await import("../src/routes/admin.product-sales-report.tsx");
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
    productId: "widget",
    q: "Widget",
    groupBy: "product",
    categoryIds: JSON.stringify(["drinkware"]),
    categoryMatch: "any",
    page: 2,
    pageSize: "25",
    sortBy: "netSales",
    direction: "asc",
  });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    reportUnavailable: false,
    report: {
      startDate: "2026-12-20",
      endDate: "2026-12-21",
      timeZone: "UTC",
      dateBasis: "order_placement",
      refundAttribution: "refund_event_date",
      groupBy: "product",
      ordersIncluded: 5,
      ordersMissingSalesSnapshot: 0,
      ordersMissingRefundAllocation: 0,
      complete: true,
      totalItems: 26,
      totalsByCurrency: [],
      items: [],
      nextCursor: "25",
    },
  });
  const queuedJobId = "4ec4d4db-473c-4d26-8fd9-b364645ea810";
  const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(JSON.stringify({ result: { status: "queued", jobId: queuedJobId } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
  window.history.replaceState(
    null,
    "",
    "/admin/product-sales-report?startDate=2026-12-20&endDate=2026-12-21&groupBy=product&productId=widget&page=2&pageSize=25",
  );
  const replaceState = vi.spyOn(window.history, "replaceState");
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Product sales report route has no component");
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

  fireEvent.click(screen.getByRole("button", { name: "Download product sales CSV" }));
  expect(await screen.findByText(/spans multiple pages/)).toBeTruthy();
  expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
    method: "POST",
    credentials: "same-origin",
  });
  const requestBody = z
    .object({
      startDate: z.string(),
      endDate: z.string(),
      groupBy: z.string(),
      productId: z.string(),
      search: z.string(),
      categoryIds: z.array(z.string()),
      categoryMatch: z.string(),
      sortBy: z.string(),
      direction: z.string(),
      requestId: z.string(),
    })
    .parse(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as unknown);
  expect(requestBody).toMatchObject({
    startDate: "2026-12-20",
    endDate: "2026-12-21",
    groupBy: "product",
    productId: "widget",
    search: "Widget",
    categoryIds: ["drinkware"],
    categoryMatch: "any",
    sortBy: "netSales",
    direction: "asc",
  });
  expect(requestBody.requestId).toEqual(expect.stringMatching(/^[0-9a-f-]{36}$/));
  const nextUrl = new URL(String(replaceState.mock.calls.at(-1)?.[2]), window.location.origin);
  expect(nextUrl.searchParams.get("exportJob")).toBe(queuedJobId);
  expect(nextUrl.searchParams.get("startDate")).toBe("2026-12-20");
  expect(nextUrl.searchParams.get("productId")).toBe("widget");
  expect(nextUrl.searchParams.get("pageSize")).toBe("25");
});

it("downloads a ready background CSV only through the authenticated job operation", async () => {
  const { Route } = await import("../src/routes/admin.product-sales-report.tsx");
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
    exportJobStatus: {
      status: "ready",
      mailStatus: "sent",
      fileName: "products.csv",
      rowCount: 2,
      complete: false,
    },
    exportJobUnavailable: false,
  });
  const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(
      JSON.stringify({
        result: { status: "ready", fileName: "products.csv", csv: "product\r\nMug\r\n" },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    ),
  );

  const createObjectUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:product-sales");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  const anchorClick = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(() => undefined);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Product sales report route has no component");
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
      "Downloaded the queued product sales CSV. The report is marked incomplete.",
    ),
  ).toBeTruthy();
  const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
  expect(requestUrl.pathname).toBe(
    "/api/cms/v1/ops/tancommerceDownloadProductSalesReportCsvExport",
  );
  expect(JSON.parse(requestUrl.searchParams.get("input") ?? "{}") as unknown).toEqual({ jobId });
  expect(createObjectUrl).toHaveBeenCalled();
  expect(anchorClick).toHaveBeenCalled();
});

it("shows a safe unavailable state when the staff product report fails", async () => {
  const { Route } = await import("../src/routes/admin.product-sales-report.tsx");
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
    throw new Error("Product sales report route has no component");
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

  expect(screen.getByRole("alert").textContent).toContain("Product sales report is unavailable");
});

it("shows separate sales charts for the sold variations of a variable product", async () => {
  const { Route } = await import("../src/routes/admin.product-sales-report.tsx");
  const session = normalizeSession({
    id: "staff-1",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
    permissions: ["content.read"],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({
    startDate: "2026-12-18",
    endDate: "2026-12-20",
    productId: "variable-mug",
  });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    reportUnavailable: false,
    report: {
      startDate: "2026-12-18",
      endDate: "2026-12-20",
      timeZone: "UTC",
      dateBasis: "order_placement",
      refundAttribution: "refund_event_date",
      groupBy: "variant",
      variationChartItems: [
        { variantId: "mug-blue", sku: "MUG-BLUE" },
        { variantId: "mug-red", sku: "MUG-RED" },
      ],
      dailyTotalsByVariant: [
        {
          date: "2026-12-18",
          variantId: "mug-blue",
          currency: "USD",
          itemsSold: 2,
          netSales: 2000,
          orders: 1,
        },
        {
          date: "2026-12-20",
          variantId: "mug-red",
          currency: "USD",
          itemsSold: 1,
          netSales: 1500,
          orders: 1,
        },
      ],
      ordersIncluded: 2,
      ordersMissingSalesSnapshot: 0,
      ordersMissingRefundAllocation: 0,
      complete: true,
      totalItems: 2,
      totalsByCurrency: [{ currency: "USD", itemsSold: 3, netSales: 3500, orders: 2 }],
      dailyTotalsByCurrency: [
        { date: "2026-12-18", currency: "USD", itemsSold: 2, netSales: 2000, orders: 1 },
        { date: "2026-12-20", currency: "USD", itemsSold: 1, netSales: 1500, orders: 1 },
      ],
      items: [],
      nextCursor: null,
    },
    productPicker: null,
    productPickerUnavailable: false,
    categoryPicker: null,
    categoryPickerUnavailable: false,
    periodComparison: null,
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Product sales report route has no component");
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

  expect(screen.getByRole("heading", { name: "Variation sales trends" })).toBeTruthy();
  expect(screen.getByText("MUG-BLUE: Items sold by day")).toBeTruthy();
  expect(screen.getByText("MUG-RED: Items sold by day")).toBeTruthy();
});
