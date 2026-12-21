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
import { cleanup, render, screen } from "@testing-library/react";
import "./checkout-host-fixture.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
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
    q: "Ceramics",
    sortBy: "netSales",
  });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    reportUnavailable: false,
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
  expect(screen.getByRole("table", { name: "Product category sales by currency" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Ceramics" }).getAttribute("href")).toContain(
    "categoryId=category-ceramics",
  );
  expect(screen.getByRole("link", { name: "Sort by Products" }).getAttribute("href")).toContain(
    "sortBy=products",
  );
  expect(screen.getByText(/Category rows can sum above these totals/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "Next page" }).getAttribute("href")).toContain(
    "cursor=1",
  );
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
