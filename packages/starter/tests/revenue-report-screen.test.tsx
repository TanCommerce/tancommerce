// @vitest-environment jsdom
import { normalizeSession } from "@tanstack/cms-core";
import { CmsAuthProvider } from "@tanstack/cms-ui-react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { cleanup, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import "./checkout-host-fixture.ts";

const { Route } = await import("../src/routes/admin.revenue-report.tsx");
const session = normalizeSession({
  id: "staff-1",
  name: "Store Admin",
  email: "staff@example.test",
  role: "admin",
  permissions: ["content.read"],
});

function renderReport(result: ReturnType<typeof Route.useLoaderData>) {
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({});
  vi.spyOn(Route, "useLoaderData").mockReturnValue(result);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Revenue report route has no component");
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
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("shows currency totals and explicitly warns when source snapshots are incomplete", () => {
  renderReport({
    reportUnavailable: false,
    report: {
      startDate: "2026-12-20",
      endDate: "2026-12-20",
      timeZone: "UTC",
      dateBasis: "order_placement",
      refundDateBasis: "original_order_placement",
      complete: false,
      interval: "day",
      totalsByInterval: [
        {
          intervalStart: "2026-12-20",
          complete: false,
          totalsByCurrency: [
            {
              currency: "USD",
              orders: 1,
              ordersMissingSnapshot: 1,
              ordersMissingRefundAllocation: 0,
              ordersWithUnsupportedFees: 0,
              ordersMissingItemQuantity: 1,
              ordersMissingCouponIdentity: 0,
              complete: false,
              itemsSold: null,
              couponCount: null,
              grossSales: null,
              returns: null,
              coupons: null,
              netSales: null,
              taxes: null,
              shipping: null,
              totalSales: null,
            },
          ],
        },
      ],
      totalsByCurrency: [
        {
          currency: "USD",
          orders: 1,
          ordersMissingSnapshot: 1,
          ordersMissingRefundAllocation: 0,
          ordersWithUnsupportedFees: 0,
          ordersMissingItemQuantity: 1,
          ordersMissingCouponIdentity: 0,
          complete: false,
          itemsSold: null,
          couponCount: null,
          grossSales: null,
          returns: null,
          coupons: null,
          netSales: null,
          taxes: null,
          shipping: null,
          totalSales: null,
        },
      ],
    },
  });
  expect(screen.getByRole("heading", { name: "Revenue report" })).toBeTruthy();
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Group by" }).value).toBe("day");
  expect(screen.getByRole("alert").textContent).toContain("report is incomplete");
  expect(screen.getByRole("table", { name: "Saved revenue by currency" })).toBeTruthy();
  expect(screen.getByRole("table", { name: "Revenue by day" })).toBeTruthy();
  expect(screen.getAllByText("Unavailable").length).toBeGreaterThan(0);
  expect(screen.getByRole("link", { name: "Download report CSV" })).toBeTruthy();
});

it("shows and preserves report periods when the selected range has no orders", () => {
  renderReport({
    reportUnavailable: false,
    report: {
      startDate: "2026-12-18",
      endDate: "2026-12-20",
      timeZone: "UTC",
      dateBasis: "order_placement",
      refundDateBasis: "original_order_placement",
      complete: true,
      interval: "day",
      totalsByCurrency: [],
      totalsByInterval: [
        { intervalStart: "2026-12-18", complete: true, totalsByCurrency: [] },
        { intervalStart: "2026-12-19", complete: true, totalsByCurrency: [] },
        { intervalStart: "2026-12-20", complete: true, totalsByCurrency: [] },
      ],
    },
  });

  expect(screen.getByText("2026-12-18: No orders for this period.")).toBeTruthy();
  expect(screen.getByText("2026-12-19: No orders for this period.")).toBeTruthy();
  expect(screen.getByText("2026-12-20: No orders for this period.")).toBeTruthy();
});

it("shows an unavailable state when the staff report cannot be loaded", () => {
  renderReport({ report: null, reportUnavailable: true });
  expect(screen.getByRole("alert").textContent).toContain("Revenue report is unavailable");
});

it("prompts for dates before requesting data", () => {
  renderReport({ report: null, reportUnavailable: false });
  expect(screen.getByRole("status").textContent).toContain("Choose a date range");
});
