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
    startDate: "2026-03-08",
    endDate: "2026-03-08",
  });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    reportUnavailable: false,
    report: {
      startDate: "2026-03-08",
      endDate: "2026-03-08",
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
  expect(
    screen.getByRole("table", { name: "Private download authorizations by store-local date" }),
  ).toBeTruthy();
  expect(
    screen.getByRole("table", { name: "Recorded private download authorizations" }),
  ).toBeTruthy();
  expect(screen.getByText("Guide.pdf")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Next page" })).toBeTruthy();
  expect(
    screen.getByText(/cannot confirm that a shopper received the complete response/),
  ).toBeTruthy();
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
