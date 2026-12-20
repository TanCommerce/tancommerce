// @vitest-environment jsdom
import { createElement } from "react";
import { CmsAuthProvider } from "@tanstack/cms-ui-react";
import { normalizeSession } from "@tanstack/cms-core";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
});

vi.mock("@tanstack/react-router", async (importOriginal) => {
  // oxlint-disable-next-line typescript/consistent-type-imports
  const original = await importOriginal<typeof import("@tanstack/react-router")>();
  return { ...original, useRouter: () => ({ invalidate: () => Promise.resolve() }) };
});

it("renders private low-stock controls and submits revisioned settings", async () => {
  const { Route } = await import("../src/routes/admin.stock-alerts.tsx");
  const session = normalizeSession({
    id: "admin",
    name: "Admin",
    email: "admin@example.test",
    role: "admin",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    enabled: false,
    lowStockThreshold: 2,
    noStockEnabled: false,
    outOfStockThreshold: 0,
    backorderEnabled: true,
    recipients: [],
    revision: 3,
    mailConfigured: true,
  });
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      result: {
        enabled: true,
        lowStockThreshold: 4,
        noStockEnabled: true,
        outOfStockThreshold: 1,
        backorderEnabled: true,
        recipients: ["merchant@example.test"],
        revision: 4,
        mailConfigured: true,
      },
    }),
  });
  vi.stubGlobal("fetch", fetchMock);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Stock alerts settings route has no component");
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

  expect(screen.getByRole("heading", { name: "Stock alerts" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Open the stock report" }).getAttribute("href")).toBe(
    "/admin/stock-report",
  );
  expect(
    screen.getByText(/Tracked variants at or below this threshold are unavailable to shoppers/),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: "Enable low-stock email alerts" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Enable out-of-stock email alerts" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Enable backorder email alerts" }));
  fireEvent.change(screen.getByLabelText("Low-stock threshold"), { target: { value: "4" } });
  fireEvent.change(screen.getByLabelText(/Out-of-stock threshold/), { target: { value: "1" } });
  fireEvent.change(screen.getByLabelText(/Merchant email recipients/), {
    target: { value: "MERCHANT@example.test" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save stock alert settings" }));

  await waitFor(() => expect(screen.getByText("Stock alert settings saved.")).toBeTruthy());
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/cms/v1/ops/tancommerceSaveStockAlertSettings",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({
        enabled: true,
        lowStockThreshold: 4,
        noStockEnabled: true,
        outOfStockThreshold: 1,
        backorderEnabled: false,
        recipients: ["merchant@example.test"],
        expectedRevision: 3,
      }),
    }),
  );
});

it("explains that delivery waits for a host mail adapter", async () => {
  const { Route } = await import("../src/routes/admin.stock-alerts.tsx");
  const session = normalizeSession({
    id: "admin",
    name: "Admin",
    email: "admin@example.test",
    role: "admin",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    enabled: true,
    lowStockThreshold: 2,
    noStockEnabled: true,
    outOfStockThreshold: 0,
    backorderEnabled: true,
    recipients: ["merchant@example.test"],
    revision: 1,
    mailConfigured: false,
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Stock alerts settings route has no component");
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

  expect(
    screen.getByText(
      "No host mail adapter is configured. Alerts will remain queued until one is available.",
    ),
  ).toBeTruthy();
});
