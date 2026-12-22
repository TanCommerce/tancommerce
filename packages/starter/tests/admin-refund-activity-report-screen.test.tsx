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

it("shows confirmed refund totals, excluded provider outcomes, and scope limits in the admin shell", async () => {
  const { Route } = await import("../src/routes/admin.refund-activity-report.tsx");
  const session = normalizeSession({
    id: "staff-1",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
    permissions: ["content.read"],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({
    startDate: "2026-01-01",
    endDate: "2026-01-01",
  });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    reportUnavailable: false,
    report: {
      scope: "single_store_refund_ledger",
      ordersScanned: 18,
      marketplaceOrdersExcluded: 2,
      startDate: "2026-01-01",
      endDate: "2026-01-01",
      timeZone: "America/Los_Angeles",
      dateBasis: "refund_entry_created_at",
      recordedRefundCount: 1,
      providerOutcomesExcludedByStatus: {
        provider_pending: 1,
        provider_unknown: 0,
        provider_failed: 0,
      },
      totalsByCurrency: [{ currency: "USD", amount: 2500, refunds: 1 }],
      byDate: [{ date: "2026-01-01", currency: "USD", amount: 2500, refunds: 1 }],
    },
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Refund activity report route has no component");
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

  expect(screen.getByRole("heading", { name: "Refund activity report" })).toBeTruthy();
  expect(
    screen.getByRole("table", {
      name: "Recorded refund activity by store-local ledger date and currency",
    }),
  ).toBeTruthy();
  expect(screen.getByText(/USD: \$25\.00/)).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toContain("1 provider refund outcome is");
  expect(document.body.textContent).toContain("does not prove provider settlement");
  expect(document.body.textContent).not.toContain("staff@example.test");
});

it("shows a safe unavailable state without the admin shell for an API-key session", async () => {
  const { Route } = await import("../src/routes/admin.refund-activity-report.tsx");
  const session = normalizeSession({
    id: "api-1",
    name: "API key",
    email: "api@example.test",
    role: "admin",
    permissions: ["content.read"],
    scope: { apiKeyId: "key-1" },
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({ startDate: "2026-01-01" });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({ report: null, reportUnavailable: true });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Refund activity report route has no component");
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

  expect(screen.getByRole("alert").textContent).toContain("Refund activity report is unavailable");
});
