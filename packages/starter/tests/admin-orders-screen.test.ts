import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { normalizeSession } from "@tanstack/cms-core";
import { CmsAuthProvider } from "@tanstack/cms-ui-react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { afterEach, expect, it, vi } from "vite-plus/test";
import "./checkout-host-fixture.ts";

afterEach(() => vi.restoreAllMocks());

vi.mock("@tanstack/react-router", async (importOriginal) => {
  // oxlint-disable-next-line typescript/consistent-type-imports
  const original = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...original,
    Link: ({ children, to }: { children: React.ReactNode; to: string }) =>
      createElement("a", { href: to }, children),
  };
});

function renderRoute(component: React.ComponentType, session: ReturnType<typeof normalizeSession>) {
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
  return renderToStaticMarkup(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(CmsAuthProvider, {
        initialSession: session,
        // oxlint-disable-next-line react/no-children-prop
        children: createElement(component),
      }),
    }),
  );
}

it("renders scoped order summaries and an authorized detail in the CMS admin shell", async () => {
  const { Route } = await import("../src/routes/admin.orders.tsx");
  const session = normalizeSession({
    id: "staff-1",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({
    status: "processing",
    q: "TC-100",
    orderId: "order-100",
  });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    page: {
      items: [
        {
          orderId: "order-100",
          orderNumber: "TC-100",
          status: "processing",
          paymentStatus: "paid",
          fulfillmentStatus: "ready",
          amount: 4600,
          currency: "USD",
          itemCount: 1,
        },
      ],
      nextCursor: null,
    },
    detail: {
      orderId: "order-100",
      orderNumber: "TC-100",
      customerEmail: "buyer@example.test",
      status: "processing",
      paymentStatus: "paid",
      fulfillmentStatus: "ready",
      amount: 4600,
      currency: "USD",
      itemCount: 1,
      items: [{ variantId: "mug-blue", quantity: 2, unitAmount: 2300 }],
    },
    detailUnavailable: false,
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Admin orders route has no component");
  }

  const html = renderRoute(Screen, session);

  expect(html).toContain("Skip to content");
  expect(html).toContain("Authorized store orders");
  expect(html).toContain("TC-100");
  expect(html).toContain("buyer@example.test");
  expect(html).toContain("mug-blue: 2 × $23.00");
  expect(html).toContain('aria-label="Filter orders"');
  expect(html).toContain("Back to orders");
  expect(html).not.toContain("providerPaymentIdentity");
  expect(html.match(/<main\b/g)).toHaveLength(1);
});

it("does not render order data for a staff session without content read permission", async () => {
  const { Route } = await import("../src/routes/admin.orders.tsx");
  const session = normalizeSession({
    isAuthenticated: true,
    isAdmin: false,
    user: { id: "viewer", role: "viewer" },
    role: "recovery",
    permissions: [],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({});
  vi.spyOn(Route, "useLoaderData").mockReturnValue(null);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Admin orders route has no component");
  }

  const html = renderRoute(Screen, session);

  expect(html).toContain("Order administration requires an authorized CMS staff session.");
  expect(html).not.toContain("Authorized store orders");
  expect(html).not.toContain("TC-100");
});
