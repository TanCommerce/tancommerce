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

it("shows email-based spend and order totals in the CMS admin shell", async () => {
  const { Route } = await import("../src/routes/admin.customers-report.tsx");
  const session = normalizeSession({
    id: "staff-1",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
    permissions: ["content.read"],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({ startDate: "2026-12-20", endDate: "2026-12-20" });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    reportUnavailable: false,
    report: {
      startDate: "2026-12-20",
      endDate: "2026-12-20",
      timeZone: "UTC",
      identityBasis: "normalized_order_email",
      spendBasis: "order_amount_less_recorded_refunds",
      search: "",
      sortBy: "email",
      direction: "asc",
      limit: 50,
      nextCursor: "1",
      customerCount: 2,
      customers: [
        {
          email: "shopper@example.test",
          currency: "USD",
          orderCount: 2,
          totalSpend: 2500,
          averageOrderValue: 1250,
          firstOrderAt: "2026-12-20",
          lastOrderAt: "2026-12-20",
        },
      ],
    },
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Customers report route has no component");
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

  expect(screen.getByRole("heading", { name: "Customers report" })).toBeTruthy();
  expect(
    screen.getByRole("table", { name: "Customer order and spend totals by currency" }),
  ).toBeTruthy();
  expect(screen.getByText("shopper@example.test")).toBeTruthy();
  expect(screen.getByText("$25.00")).toBeTruthy();
  expect(screen.getByText("$12.50")).toBeTruthy();
  expect(screen.getByLabelText("Email contains")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Next customer page" })).toBeTruthy();
  expect(document.body.textContent).toContain("canonical customer directory");
});

it("withholds customer rows from API-key sessions", async () => {
  const { Route } = await import("../src/routes/admin.customers-report.tsx");
  const session = normalizeSession({
    id: "api-1",
    name: "API key",
    email: "api@example.test",
    role: "admin",
    permissions: ["content.read"],
    scope: { apiKeyId: "key-1" },
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({ startDate: "2026-12-20", endDate: "2026-12-20" });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({ report: null, reportUnavailable: true });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Customers report route has no component");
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

  expect(screen.getByRole("alert").textContent).toContain("Customers report is unavailable");
  expect(document.querySelector("[data-admin-shell]")).toBeNull();
});
