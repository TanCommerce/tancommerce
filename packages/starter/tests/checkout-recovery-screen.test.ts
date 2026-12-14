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
import "./checkout-host-fixture.ts";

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

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("renders the recovery page inside the CMS admin shell for staff", async () => {
  const { Route } = await import("../src/routes/admin.checkout-recovery.tsx");
  const session = normalizeSession({
    id: "admin",
    name: "Admin",
    email: "admin@example.test",
    role: "admin",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({ items: [], nextCursor: null });
  vi.spyOn(Route, "useSearch").mockReturnValue({ kind: "payment" });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Recovery route has no component");
  }
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });

  const html = renderToStaticMarkup(
    // React's provider types require children in the props when using createElement.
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
  expect(html).toContain("Skip to content");
  expect(html).toContain("Checkout recovery");
  expect(html).toContain("There are no recovery targets.");
  expect(html.match(/<main\b/g)).toHaveLength(1);
});

it("keeps recovery visible to granted staff without content read permission", async () => {
  const { Route } = await import("../src/routes/admin.checkout-recovery.tsx");
  const session = normalizeSession({
    isAuthenticated: true,
    isAdmin: false,
    user: { id: "staff", role: "recovery" },
    role: "recovery",
    permissions: [],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({ items: [], nextCursor: null });
  vi.spyOn(Route, "useSearch").mockReturnValue({ kind: "payment" });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Recovery route has no component");
  }

  const html = renderToStaticMarkup(createElement(Screen));
  expect(html).toContain("Checkout recovery");
  expect(html).toContain("There are no recovery targets.");
  expect(html.match(/<main\b/g)).toHaveLength(1);
});

it("shows no recovery records or retry controls when access is denied", async () => {
  const { Route } = await import("../src/routes/admin.checkout-recovery.tsx");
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
    throw new Error("Recovery route has no component");
  }
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
  const html = renderToStaticMarkup(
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
  expect(html).toContain("Checkout recovery requires an authorized CMS session.");
  expect(html).not.toContain("Retry payment");
  expect(html).not.toContain("Checkout recovery targets");
});

it("submits the matching payment and fulfillment recovery operations from the Start screen", async () => {
  const { Route } = await import("../src/routes/admin.checkout-recovery.tsx");
  const session = normalizeSession({
    id: "admin",
    name: "Admin",
    email: "admin@example.test",
    role: "admin",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  const loadedData = vi.spyOn(Route, "useLoaderData");
  const search = vi.spyOn(Route, "useSearch");
  const fetchMock = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
    const operation = url.split("/").at(-1);
    return {
      ok: true,
      json: async () => ({
        result:
          operation === "tancommerceRetryPaymentConfirmation"
            ? { processingState: "processed" }
            : { fulfillmentStatus: "ready" },
      }),
    };
  });
  vi.stubGlobal("fetch", fetchMock);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Recovery route has no component");
  }

  for (const kind of ["payment", "fulfillment"] as const) {
    search.mockReturnValue({ kind });
    loadedData.mockReturnValue({
      items: [
        kind === "payment"
          ? {
              confirmationId: "confirmation-1",
              checkoutId: "checkout-1",
              processingState: "pending",
            }
          : { orderId: "order-1", checkoutId: "checkout-1", fulfillmentStatus: "exception" },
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
    fireEvent.click(screen.getByRole("button", { name: `Retry ${kind}` }));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(
        kind === "payment" ? "Payment replay processed." : "Fulfillment ready.",
      ),
    );
    expect(fetchMock).toHaveBeenLastCalledWith(
      kind === "payment"
        ? "/api/cms/v1/ops/tancommerceRetryPaymentConfirmation"
        : "/api/cms/v1/ops/tancommerceRetryFulfillment",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify(
          kind === "payment" ? { confirmationId: "confirmation-1" } : { orderId: "order-1" },
        ),
      }),
    );
    cleanup();
  }
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
