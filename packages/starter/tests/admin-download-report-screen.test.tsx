// @vitest-environment jsdom
import { createElement } from "react";
import { CmsAuthProvider } from "@tanstack/cms-ui-react";
import { normalizeSession } from "@tanstack/cms-core";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { afterEach, expect, it, vi } from "vite-plus/test";
import "./checkout-host-fixture.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("shows date totals and private download authorization rows in the CMS admin shell", async () => {
  const { Route } = await import("../src/routes/admin.download-report.tsx");
  const session = normalizeSession({
    id: "staff-1",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
    permissions: ["content.read"],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({
    startDate: "2026-03-07",
    endDate: "2026-03-09",
    orderId: "checkout-order-1",
    orderNumber: "TC-100",
    customerEmailSearch: "buyer+",
    productSearch: "manual",
    filterMatch: "any",
  });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    reportUnavailable: false,
    report: {
      startDate: "2026-03-07",
      endDate: "2026-03-09",
      orderId: "checkout-order-1",
      orderNumber: "TC-100",
      customerEmailSearch: "buyer+",
      productSearch: "manual",
      filterMatch: "any",
      timeZone: "America/New_York",
      dateBasis: "download_authorization",
      downloadAuthorizations: 2,
      byDate: [{ date: "2026-03-08", downloadAuthorizations: 2 }],
      items: [
        {
          eventId: "delivery-event-2",
          orderId: "checkout-order-1",
          productId: "manual-product",
          variantId: "manual-variant",
          fileName: "Guide.pdf",
          downloadNumber: 2,
          authorizedAt: "2026-03-08T07:00:00.000Z",
        },
      ],
      nextCursor: "25",
    },
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Downloads report route has no component");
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

  expect(screen.getByRole("heading", { name: "Downloads report" })).toBeTruthy();
  expect(screen.getByLabelText("Order ID").getAttribute("value")).toBe("checkout-order-1");
  expect(screen.getByLabelText("Order number").getAttribute("value")).toBe("TC-100");
  expect(screen.getByLabelText("Customer email contains").getAttribute("value")).toBe("buyer+");
  expect(screen.getByLabelText("Product title").getAttribute("value")).toBe("manual");
  expect(screen.getByLabelText<HTMLSelectElement>("Match filters").value).toBe("any");
  expect(screen.getByText(/Order number TC-100/)).toBeTruthy();
  expect(screen.getByText(/Customer email contains buyer\+/)).toBeTruthy();
  expect(screen.getByText(/Filters use OR matching/)).toBeTruthy();
  expect(
    screen.getByRole("table", { name: "Private download authorizations by store-local date" }),
  ).toBeTruthy();
  const chartImage = screen.getByRole("img", {
    name: "Download authorizations by day from 2026-03-07 through 2026-03-09 in America/New_York",
  });
  expect(chartImage.querySelectorAll("rect")).toHaveLength(3);
  fireEvent.click(screen.getByText("View chart data"));
  const chartDataTable = screen.getByRole("table", {
    name: "Download authorizations by store-local day",
  });
  expect(within(chartDataTable).getByRole("row", { name: "2026-03-07 0" })).toBeTruthy();
  expect(within(chartDataTable).getByRole("row", { name: "2026-03-08 2" })).toBeTruthy();
  expect(within(chartDataTable).getByRole("row", { name: "2026-03-09 0" })).toBeTruthy();
  expect(
    screen.getByRole("table", { name: "Recorded private download authorizations" }),
  ).toBeTruthy();
  expect(screen.getByText("Guide.pdf")).toBeTruthy();
  const productSalesLink = screen.getByRole("link", { name: "manual-product" });
  const productSalesUrl = new URL(
    productSalesLink.getAttribute("href") ?? "",
    "https://store.test",
  );
  expect(productSalesUrl.pathname).toBe("/admin/product-sales-report");
  expect(productSalesUrl.searchParams.get("productId")).toBe("manual-product");
  expect(productSalesUrl.searchParams.get("startDate")).toBe("2026-03-07");
  expect(productSalesUrl.searchParams.get("endDate")).toBe("2026-03-09");
  const orderDetailsLink = screen.getByRole("link", { name: "checkout-order-1" });
  const orderDetailsUrl = new URL(
    orderDetailsLink.getAttribute("href") ?? "",
    "https://store.test",
  );
  expect(orderDetailsUrl.pathname).toBe("/admin/orders");
  expect(orderDetailsUrl.searchParams.get("orderId")).toBe("checkout-order-1");
  expect(orderDetailsUrl.searchParams.get("reportStartDate")).toBe("2026-03-07");
  expect(orderDetailsUrl.searchParams.get("reportEndDate")).toBe("2026-03-09");
  expect(screen.queryByRole("link", { name: "Guide.pdf" })).toBeNull();
  const nextPageUrl = new URL(
    screen.getByRole("link", { name: "Next page" }).getAttribute("href") ?? "",
    "https://store.test",
  );
  expect(nextPageUrl.searchParams.get("orderId")).toBe("checkout-order-1");
  expect(nextPageUrl.searchParams.get("orderNumber")).toBe("TC-100");
  expect(nextPageUrl.searchParams.get("customerEmailSearch")).toBe("buyer+");
  expect(nextPageUrl.searchParams.get("productSearch")).toBe("manual");
  expect(nextPageUrl.searchParams.get("filterMatch")).toBe("any");
  const clearFiltersUrl = new URL(
    screen.getByRole("link", { name: "Clear filters" }).getAttribute("href") ?? "",
    "https://store.test",
  );
  expect(clearFiltersUrl.searchParams.get("startDate")).toBe("2026-03-07");
  expect(clearFiltersUrl.searchParams.get("endDate")).toBe("2026-03-09");
  expect(clearFiltersUrl.searchParams.has("orderId")).toBe(false);
  expect(clearFiltersUrl.searchParams.has("orderNumber")).toBe(false);
  expect(clearFiltersUrl.searchParams.has("customerEmailSearch")).toBe(false);
  expect(clearFiltersUrl.searchParams.has("productSearch")).toBe(false);
  expect(clearFiltersUrl.searchParams.has("filterMatch")).toBe(false);
  expect(
    screen.getByText(/cannot confirm that a shopper received the complete response/),
  ).toBeTruthy();
});

it("lets staff change chart intervals for eligible report ranges", async () => {
  const { DownloadReportChart } = await import("../src/download-report-chart-view.tsx");
  render(
    createElement(DownloadReportChart, {
      startDate: "2026-03-02",
      endDate: "2026-03-22",
      timeZone: "America/New_York",
      byDate: [
        { date: "2026-03-02", downloadAuthorizations: 2 },
        { date: "2026-03-20", downloadAuthorizations: 3 },
      ],
    }),
  );

  const selector = screen.getByRole<HTMLSelectElement>("combobox", { name: "Chart interval" });
  expect([...selector.options].map((option) => option.value)).toEqual(["day", "week"]);
  fireEvent.change(selector, { target: { value: "week" } });
  expect(
    screen
      .getByRole("img", {
        name: "Download authorizations by week from 2026-03-02 through 2026-03-22 in America/New_York",
      })
      .querySelectorAll("rect"),
  ).toHaveLength(3);
  fireEvent.click(screen.getByText("View chart data"));
  expect(
    screen.getByRole("table", { name: "Download authorizations by store-local week" }),
  ).toBeTruthy();
});

it("shows an explicit message when the selected report range exceeds chart coverage", async () => {
  const { DownloadReportChart } = await import("../src/download-report-chart-view.tsx");
  render(
    createElement(DownloadReportChart, {
      startDate: "2025-01-01",
      endDate: "2026-01-02",
      timeZone: "UTC",
      byDate: [],
    }),
  );

  expect(screen.getByRole("status").textContent).toContain("supports up to 366 daily dates");
});

it("shows an unavailable state when the staff report request fails", async () => {
  const { Route } = await import("../src/routes/admin.download-report.tsx");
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
    throw new Error("Downloads report route has no component");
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

  expect(screen.getByRole("alert").textContent).toContain("Downloads report is unavailable");
});

it("exports the full date range and explains the synchronous CSV row cap", async () => {
  const { Route } = await import("../src/routes/admin.download-report.tsx");
  const session = normalizeSession({
    id: "staff-1",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
    permissions: ["content.read"],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    orderId: "checkout-order-1",
    orderNumber: "TC-100",
    customerEmailSearch: "buyer+",
    productSearch: "manual",
    filterMatch: "any",
    sortBy: "productTitle",
    direction: "asc",
    cursor: "25",
  });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    reportUnavailable: false,
    report: {
      startDate: "2026-03-08",
      endDate: "2026-03-08",
      orderId: "checkout-order-1",
      orderNumber: "TC-100",
      customerEmailSearch: "buyer+",
      productSearch: "manual",
      filterMatch: "any",
      sortBy: "productTitle",
      direction: "asc",
      timeZone: "America/New_York",
      dateBasis: "download_authorization",
      downloadAuthorizations: 30,
      byDate: [{ date: "2026-03-08", downloadAuthorizations: 30 }],
      items: [],
      nextCursor: null,
    },
  });
  const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(
      JSON.stringify({
        result: {
          status: "limit_exceeded",
          rowCount: 5001,
          rowLimit: 5000,
          orderId: "checkout-order-1",
          orderNumber: "TC-100",
          customerEmailSearch: "buyer+",
          filterMatch: "any",
          sortBy: "productTitle",
          direction: "asc",
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    ),
  );
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Downloads report route has no component");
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

  fireEvent.click(screen.getByRole("button", { name: "Download report CSV" }));
  expect(await screen.findByText(/date range contains 5001 matching events/)).toBeTruthy();
  expect(screen.getByLabelText("Product title").getAttribute("value")).toBe("manual");
  expect(screen.getByLabelText<HTMLSelectElement>("Match filters").value).toBe("any");
  expect(screen.getByLabelText<HTMLSelectElement>("Sort by").value).toBe("productTitle");
  expect(screen.getByLabelText<HTMLSelectElement>("Sort direction").value).toBe("asc");
  const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
  expect(requestUrl.pathname).toBe("/api/cms/v1/ops/tancommerceExportDownloadReportCsv");
  expect(JSON.parse(requestUrl.searchParams.get("input") ?? "{}") as unknown).toEqual({
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    orderId: "checkout-order-1",
    orderNumber: "TC-100",
    customerEmailSearch: "buyer+",
    productSearch: "manual",
    filterMatch: "any",
    sortBy: "productTitle",
    direction: "asc",
  });
  expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
    cache: "no-store",
    credentials: "same-origin",
  });
});
