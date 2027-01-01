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

it("shows aggregate account and guest order counts in the CMS admin shell", async () => {
  const { Route } = await import("../src/routes/admin.customer-orders-report.tsx");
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
      dateBasis: "order_placement",
      eligibleOrderStatuses: ["on-hold", "processing", "fulfilled"],
      ordersIncluded: 3,
      uniqueEmailAddresses: 2,
      ordersWithEmail: 2,
      byShopperKind: { accountOrders: 1, guestOrders: 1, unclassifiedOrders: 1 },
      byDate: [
        {
          date: "2026-12-20",
          accountOrders: 1,
          guestOrders: 1,
          unclassifiedOrders: 1,
          ordersWithEmail: 2,
          uniqueEmailAddresses: 2,
        },
      ],
      complete: false,
    },
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Customer orders report route has no component");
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

  expect(screen.getByRole("heading", { name: "Customer orders report" })).toBeTruthy();
  expect(
    screen.getByRole("table", { name: "Customer order counts by store-local date" }),
  ).toBeTruthy();
  expect(screen.getByText("Account orders: 1")).toBeTruthy();
  expect(screen.getByText("Guest orders: 1")).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toContain("1 eligible order has");
  expect(document.body.textContent).not.toContain("customer@example.test");
  expect(document.body.textContent).not.toContain("order-private-id");
});

it("shows a safe unavailable state and withholds the admin shell from API-key sessions", async () => {
  const { Route } = await import("../src/routes/admin.customer-orders-report.tsx");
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
    throw new Error("Customer orders report route has no component");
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

  expect(screen.getByRole("alert").textContent).toContain("Customer orders report is unavailable");
  expect(document.querySelector("[data-admin-shell]")).toBeNull();
});
