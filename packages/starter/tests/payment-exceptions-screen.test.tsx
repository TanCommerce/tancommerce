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
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "./checkout-host-fixture.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("passes validated search parameters to the server loader as an object", async () => {
  const { Route } = await import("../src/routes/admin.payment-exceptions.tsx");
  const loaderDeps = Route.options.loaderDeps;
  if (!loaderDeps) {
    throw new Error("Payment exceptions route has no loader dependencies");
  }

  expect(loaderDeps({ search: { cursor: "cursor-1" } })).toEqual({ cursor: "cursor-1" });
});

it("shows recorded payment exceptions to read-only staff without acknowledgement controls", async () => {
  const { Route } = await import("../src/routes/admin.payment-exceptions.tsx");
  const session = normalizeSession({
    id: "staff-reader",
    name: "Store Reader",
    email: "reader@example.test",
    role: "viewer",
    permissions: ["content.read"],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({});
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    items: [
      {
        orderId: "checkout-" + "a".repeat(64),
        provider: "stripe",
        kind: "paid_stock_unavailable",
        status: "open",
        createdAt: 1_797_838_200_000,
        notification: "delivered",
      },
    ],
    nextCursor: "scope-cursor-1",
    unavailable: false,
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Payment exceptions route has no component");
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

  expect(screen.getByRole("heading", { name: "Payment exceptions" })).toBeTruthy();
  expect(screen.getByRole("table", { name: "Payment exceptions" })).toBeTruthy();
  expect(screen.getByText("Paid order could not be fulfilled")).toBeTruthy();
  expect(screen.getByText("stripe")).toBeTruthy();
  expect(screen.getByText("Open")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Next page" }).getAttribute("href")).toContain(
    "cursor=scope-cursor-1",
  );
  expect(screen.queryByRole("button", { name: "Acknowledge exception" })).toBeNull();
});

it("records an authorized acknowledgement and keeps the exception open", async () => {
  const { Route } = await import("../src/routes/admin.payment-exceptions.tsx");
  const session = normalizeSession({
    id: "staff-publisher",
    name: "Store Publisher",
    email: "publisher@example.test",
    role: "admin",
  });
  const openException = {
    orderId: "checkout-" + "b".repeat(64),
    provider: "stripe",
    kind: "paid_stock_unavailable",
    status: "open" as const,
    createdAt: 1_797_838_200_000,
    notification: "delivered" as const,
  };
  const acknowledgedException = {
    ...openException,
    acknowledgement: { actor: "staff-publisher", at: 1_797_838_300_000 },
  };
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ result: acknowledgedException }),
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({});
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    items: [openException],
    nextCursor: null,
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Payment exceptions route has no component");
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

  fireEvent.click(screen.getByRole("button", { name: "Acknowledge exception" }));

  await waitFor(() => {
    expect(screen.getByRole("status").textContent).toContain("remains open");
    expect(screen.getByText("Acknowledged by staff-publisher")).toBeTruthy();
  });
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/cms/v1/ops/tancommerceAcknowledgePaymentException",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ orderId: openException.orderId }),
    }),
  );
});

it("shows an explicit unavailable state when the staff exception query fails", async () => {
  const { Route } = await import("../src/routes/admin.payment-exceptions.tsx");
  const session = normalizeSession({
    id: "staff-admin",
    name: "Store Admin",
    email: "admin@example.test",
    role: "admin",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({});
  vi.spyOn(Route, "useLoaderData").mockReturnValue(null);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Payment exceptions route has no component");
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

  expect(screen.getByText(/Payment exceptions are unavailable/)).toBeTruthy();
  expect(screen.queryByRole("table", { name: "Payment exceptions" })).toBeNull();
});
