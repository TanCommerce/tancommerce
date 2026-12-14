// @vitest-environment jsdom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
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
import { z } from "zod";
import "./checkout-host-fixture.ts";

afterEach(() => {
  cleanup();
});

vi.mock("@tanstack/react-router", async (importOriginal) => {
  // oxlint-disable-next-line typescript/consistent-type-imports
  const original = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...original,
    useRouter: () => ({ invalidate: () => Promise.resolve() }),
    Link: ({ children, to }: { children: React.ReactNode; to: string }) =>
      createElement("a", { href: to }, children),
  };
});

it("renders only the authorized marketplace recovery records with accessible actions", async () => {
  const { Route } = await import("../src/routes/admin.marketplace-recovery.tsx");
  const session = normalizeSession({
    id: "admin",
    name: "Admin",
    email: "admin@example.test",
    role: "admin",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    items: [
      {
        confirmationId: "confirmation-1",
        checkoutId: "checkout-marketplace-1",
        processingState: "pending",
        outcome: "paid",
        diagnosticCode: "missing_evidence",
        expectedAmount: 2300,
        expectedCurrency: "USD",
        observedAmount: null,
        observedCurrency: null,
      },
    ],
    nextCursor: null,
  });
  vi.spyOn(Route, "useSearch").mockReturnValue({ kind: "payment" });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Marketplace recovery route has no component");
  }
  const sessionContext = createRouter({
    routeTree: createRootRoute(),
    history: createMemoryHistory(),
  });
  const html = renderToStaticMarkup(
    createElement(RouterContextProvider, {
      router: sessionContext,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(CmsAuthProvider, {
        initialSession: session,
        // oxlint-disable-next-line react/no-children-prop
        children: createElement(Screen),
      }),
    }),
  );

  expect(html).toContain("Marketplace recovery");
  expect(html).toContain("Authorized marketplace recovery targets");
  expect(html).toContain("checkout-marketplace-1");
  expect(html).toContain("missing_evidence");
  expect(html).toContain('role="status" aria-live="polite"');
  expect(html).toContain('aria-label="Retry payment recovery for checkout checkout-marketplace-1"');
  expect(html).toContain('<button type="button"');
});

it("shows a generic access-denied state without exposing recovery records", async () => {
  const { Route } = await import("../src/routes/admin.marketplace-recovery.tsx");
  const session = normalizeSession({
    isAuthenticated: true,
    isAdmin: false,
    user: { id: "editor", role: "editor" },
    role: "editor",
    permissions: [],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useLoaderData").mockReturnValue(null);
  vi.spyOn(Route, "useSearch").mockReturnValue({ kind: "payment" });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Marketplace recovery route has no component");
  }
  const sessionContext = createRouter({
    routeTree: createRootRoute(),
    history: createMemoryHistory(),
  });
  const html = renderToStaticMarkup(
    createElement(RouterContextProvider, {
      router: sessionContext,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(CmsAuthProvider, {
        initialSession: session,
        // oxlint-disable-next-line react/no-children-prop
        children: createElement(Screen),
      }),
    }),
  );

  expect(html).toContain("Marketplace recovery requires an authorized CMS staff session.");
  expect(html).not.toContain("checkout-marketplace-1");
  expect(html).not.toContain("Retry payment");
});

it("submits the matching authorized marketplace recovery operation from the Start screen", async () => {
  const { Route } = await import("../src/routes/admin.marketplace-recovery.tsx");
  const session = normalizeSession({
    id: "admin",
    name: "Admin",
    email: "admin@example.test",
    role: "admin",
  });
  const fetchMock = vi
    .fn()
    .mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const input = z
        .object({ kind: z.enum(["payment", "fulfillment"]) })
        .parse(JSON.parse(String(init?.body)));
      return {
        ok: true,
        json: async () => ({
          result:
            input.kind === "payment"
              ? { processingState: "pending" }
              : { fulfillmentStatus: "ready" },
        }),
      };
    });
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  const loadedData = vi.spyOn(Route, "useLoaderData");
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Marketplace recovery route has no component");
  }

  for (const kind of ["payment", "fulfillment"] as const) {
    vi.spyOn(Route, "useSearch").mockReturnValue({ kind });
    loadedData.mockReturnValue({
      items: [
        {
          ...(kind === "payment"
            ? { confirmationId: "confirmation-payment", processingState: "pending" }
            : { orderId: "order-fulfillment", fulfillmentStatus: "exception" }),
          checkoutId: "checkout-marketplace-1",
        },
      ],
      nextCursor: null,
    });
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
    fireEvent.click(
      screen.getByRole("button", {
        name: `Retry ${kind} recovery for checkout checkout-marketplace-1`,
      }),
    );
    const expectedTarget = kind === "payment" ? "confirmation-payment" : "order-fulfillment";
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toContain(
        "Marketplace recovery " + (kind === "payment" ? "pending" : "ready") + ".",
      ),
    );
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/cms/v1/ops/tancommerceRetryMarketplaceRecovery",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ kind, targetId: expectedTarget }),
      }),
    );
    cleanup();
  }
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
