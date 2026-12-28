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

it("shows the staff stock report in the CMS admin shell with stock filters and edit links", async () => {
  const { Route } = await import("../src/routes/admin.stock-report.tsx");
  const search = { filter: "low", q: "widget" } as const;
  expect(Route.options.loaderDeps?.({ search })).toEqual(search);
  const session = normalizeSession({
    id: "staff-1",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
    permissions: ["content.read"],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({ filter: "low", q: "widget" });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    filter: "low",
    lowStockThreshold: 3,
    outOfStockThreshold: 0,
    items: [
      {
        variantId: "variant-1",
        productId: "product-1",
        productTitle: "Widget",
        sku: "WIDGET-1",
        quantity: 2,
        lowStockThreshold: 8,
        stockStatus: "in_stock",
      },
    ],
    nextCursor: null,
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Stock report route has no component");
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

  expect(screen.getByRole("heading", { name: "Stock report" })).toBeTruthy();
  expect(screen.getByRole("table", { name: "Tracked product stock" })).toBeTruthy();
  expect(screen.getByText("Widget")).toBeTruthy();
  expect(screen.getByText("2")).toBeTruthy();
  expect(screen.getByRole("columnheader", { name: "Low-stock threshold" })).toBeTruthy();
  expect(screen.getByRole("cell", { name: "8" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Most stocked" }).getAttribute("href")).toContain(
    "filter=most-stocked",
  );
  expect(screen.getByRole("link", { name: "Edit Widget variant" }).getAttribute("href")).toBe(
    "/admin/edit/product_variant/variant-1",
  );
});

it("shows an explicit unavailable state when the authorized report request fails", async () => {
  const { Route } = await import("../src/routes/admin.stock-report.tsx");
  const session = normalizeSession({
    id: "staff-1",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
    permissions: ["content.read"],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({ filter: "all" });
  vi.spyOn(Route, "useLoaderData").mockReturnValue(null);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Stock report route has no component");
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

  expect(screen.getByRole("status").textContent).toContain("Stock report is unavailable");
});
