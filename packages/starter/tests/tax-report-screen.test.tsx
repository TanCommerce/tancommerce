// @vitest-environment jsdom
import { createElement } from "react";
import { CmsAuthProvider } from "@tanstack/cms-ui-react";
import { normalizeSession } from "@tanstack/cms-core";
import { cleanup, render, screen } from "@testing-library/react";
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

it("shows saved tax totals and an incomplete-data warning in the CMS admin shell", async () => {
  const { Route } = await import("../src/routes/admin.tax-report.tsx");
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
  });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    reportUnavailable: false,
    report: {
      startDate: "2026-03-08",
      endDate: "2026-03-08",
      timeZone: "America/New_York",
      dateBasis: "order_placement_and_refund_recorded_at",
      refundsIncluded: true,
      ordersIncluded: 2,
      ordersMissingTaxBreakdown: 1,
      refundsIncludedCount: 2,
      refundsMissingRecordedAt: 1,
      refundsMissingTaxAllocation: 1,
      unconfirmedRefunds: 1,
      marketplaceOrdersWithRefunds: 0,
      complete: false,
      totalsByCurrency: [{ currency: "USD", taxAmount: -365 }],
      byDateAndRate: [
        { date: "2026-03-08", currency: "USD", rateId: "standard", taxAmount: -365 },
        { date: "2026-03-08", currency: "USD", rateId: null, taxAmount: -5 },
      ],
    },
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Tax report route has no component");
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

  expect(screen.getByRole("heading", { name: "Tax report" })).toBeTruthy();
  expect(
    screen.getByRole("table", { name: /Order and refund tax by local event date/ }),
  ).toBeTruthy();
  expect(screen.getByText("Unattributed")).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toContain("The report is incomplete");
  expect(screen.getByRole("alert").textContent).toContain("no provider creation time");
  expect(screen.getByRole("alert").textContent).toContain("no verifiable saved tax allocation");
  expect(screen.getByText(/refund tax is negative on the saved refund date/)).toBeTruthy();
});

it("shows an explicit unavailable state when the report request fails", async () => {
  const { Route } = await import("../src/routes/admin.tax-report.tsx");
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
    throw new Error("Tax report route has no component");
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

  expect(screen.getByRole("alert").textContent).toContain("Tax report is unavailable");
});

it("prompts staff to choose dates before running a report", async () => {
  const { Route } = await import("../src/routes/admin.tax-report.tsx");
  const session = normalizeSession({
    id: "staff-1",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
    permissions: ["content.read"],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({});
  vi.spyOn(Route, "useLoaderData").mockReturnValue({ report: null, reportUnavailable: false });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Tax report route has no component");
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

  expect(screen.getByRole("status").textContent).toContain("Choose a date range");
});
