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

it("shows coupon totals, per-currency rows, filtering, and sorting in the CMS admin shell", async () => {
  const { Route } = await import("../src/routes/admin.coupon-sales-report.tsx");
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
    q: "SAVE",
    compareCodes: "SAVE10\nWELCOME",
    sortBy: "amountDiscounted",
  });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    reportUnavailable: false,
    report: {
      startDate: "2026-12-20",
      endDate: "2026-12-20",
      timeZone: "UTC",
      dateBasis: "order_placement",
      ordersIncluded: 2,
      ordersMissingCouponSnapshot: 0,
      complete: true,
      totalsByCurrency: [{ currency: "USD", discountedOrders: 1, amountDiscounted: 800 }],
      items: [{ couponCode: "SAVE10", currency: "USD", orders: 1, amountDiscounted: 800 }],
      nextCursor: "1",
    },
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Coupon sales report route has no component");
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

  expect(screen.getByRole("heading", { name: "Coupon sales report" })).toBeTruthy();
  expect(screen.getByRole("table", { name: "Coupon sales by code and currency" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "SAVE10" }).getAttribute("href")).toContain(
    "couponCode=SAVE10",
  );
  expect(screen.getByRole("link", { name: "Sort by Orders" }).getAttribute("href")).toContain(
    "sortBy=orders",
  );
  const compareField = screen.getByLabelText("Compare coupon codes, one per line");
  expect(compareField.tagName).toBe("TEXTAREA");
  expect(compareField).toHaveProperty("value", "SAVE10\nWELCOME");
  expect(screen.getByText(/Comparing 2 selected coupon codes/)).toBeTruthy();
  const sortUrl = new URL(
    screen.getByRole("link", { name: "Sort by Orders" }).getAttribute("href") ?? "",
    "http://localhost",
  );
  expect(sortUrl.searchParams.get("compareCodes")).toBe("SAVE10\nWELCOME");
  expect(
    screen
      .getByRole("list", { name: "Coupon sales totals by currency" })
      .textContent?.includes("discounted across 1 order"),
  ).toBe(true);
  expect(screen.getByRole("link", { name: "Next page" }).getAttribute("href")).toContain(
    "cursor=1",
  );
});

it("shows incomplete snapshot state without exposing report internals", async () => {
  const { Route } = await import("../src/routes/admin.coupon-sales-report.tsx");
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
      startDate: "2026-12-20",
      endDate: "2026-12-20",
      timeZone: "UTC",
      dateBasis: "order_placement",
      ordersIncluded: 2,
      ordersMissingCouponSnapshot: 1,
      complete: false,
      totalsByCurrency: [],
      items: [],
      nextCursor: null,
    },
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Coupon sales report route has no component");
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

  expect(screen.getByRole("alert").textContent).toContain("1 eligible order");
  expect(screen.getByText("No coupon usage was found for these dates.")).toBeTruthy();
});

it("shows a safe unavailable state when coupon report access or discovery fails", async () => {
  const { Route } = await import("../src/routes/admin.coupon-sales-report.tsx");
  const session = normalizeSession({
    id: "staff-1",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
    permissions: ["content.read"],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({ startDate: "2026-12-20", endDate: "2026-12-20" });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({ report: null, reportUnavailable: true });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Coupon sales report route has no component");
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

  expect(screen.getByRole("alert").textContent).toContain("Coupon sales report is unavailable");
});

it("does not render the CMS admin shell for a restricted API-key session", async () => {
  const { Route } = await import("../src/routes/admin.coupon-sales-report.tsx");
  const session = normalizeSession({
    id: "api-1",
    name: "API key",
    email: "api@example.test",
    role: "admin",
    permissions: ["content.read"],
    scope: { apiKeyId: "key-1" },
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({});
  vi.spyOn(Route, "useLoaderData").mockReturnValue({ reportUnavailable: false, report: null });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Coupon sales report route has no component");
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

  expect(screen.getByRole("heading", { name: "Coupon sales report" })).toBeTruthy();
  expect(screen.getByText("Choose a date range to run the coupon sales report.")).toBeTruthy();
});
