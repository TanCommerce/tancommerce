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

const { Route } = await import("../src/routes/admin.order-profit-report.tsx");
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
    throw new Error("Order profit report route has no component");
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

it("shows known costs separately from unavailable sales and profit", () => {
  renderReport({
    reportUnavailable: false,
    report: {
      startDate: "2026-12-20",
      endDate: "2026-12-20",
      timeZone: "UTC",
      dateBasis: "order_placement",
      refundAttribution: "original_order_placement",
      complete: false,
      totalsByCurrency: [
        {
          currency: "USD",
          orders: 1,
          ordersMissingSales: 1,
          ordersMissingCost: 0,
          netSales: null,
          costOfGoods: 2000,
          grossProfit: null,
        },
      ],
    },
  });
  expect(screen.getByRole("heading", { name: "Order profit report" })).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toContain("incomplete");
  expect(screen.getByRole("table", { name: "Product profit by currency" })).toBeTruthy();
  expect(screen.getAllByText("Unavailable")).toHaveLength(2);
  expect(screen.getByText("$20.00")).toBeTruthy();
});

it("shows an unavailable state when the staff report cannot be loaded", () => {
  renderReport({ report: null, reportUnavailable: true });
  expect(screen.getByRole("alert").textContent).toContain("Profit report is unavailable");
});

it("prompts for dates before requesting data", () => {
  renderReport({ report: null, reportUnavailable: false });
  expect(screen.getByRole("status").textContent).toContain("Choose a date range");
});
