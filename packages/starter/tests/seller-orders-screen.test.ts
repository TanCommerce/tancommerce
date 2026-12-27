import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";
import "./checkout-host-fixture.ts";

vi.mock("@tanstack/react-router", async (importOriginal) => {
  // oxlint-disable-next-line typescript/consistent-type-imports
  const original = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...original,
    Link: ({ children, to }: { children: React.ReactNode; to: string }) =>
      createElement("a", { href: to }, children),
  };
});

it("shows only the allocation returned by the seller-scoped operation", async () => {
  const { Route } = await import("../src/routes/seller.orders.tsx");
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    items: [
      {
        orderId: "checkout-own",
        currency: "USD",
        sellerShare: 1610,
        lines: [
          {
            lineId: "sand-mug",
            quantity: 1,
            unitAmount: 2300,
            commission: 690,
            sellerShare: 1610,
          },
        ],
      },
    ],
    nextCursor: null,
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Seller orders route has no component");
  }
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
  const html = renderToStaticMarkup(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(Screen),
    }),
  );

  expect(html).toContain("Seller orders");
  expect(html).toContain("Order checkout-own");
  expect(html).toContain("sand-mug: 1 × $23.00");
  expect(html).toContain("seller share $16.10");
  expect(html).not.toContain("sellerId");
}, 90_000);

it("shows a generic unavailable state when seller access is denied", async () => {
  const { Route } = await import("../src/routes/seller.orders.tsx");
  vi.spyOn(Route, "useLoaderData").mockReturnValue(null);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Seller orders route has no component");
  }
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
  const html = renderToStaticMarkup(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(Screen),
    }),
  );

  expect(html).toContain("Seller order access is unavailable for this account.");
  expect(html).toContain('role="status"');
  expect(html).not.toContain("checkout-own");
});

it("shows seller coupons and the authoring form only when coupon access is available", async () => {
  const { Route } = await import("../src/routes/seller.coupons.tsx");
  vi.spyOn(Route, "useSearch").mockReturnValue({ offset: 0 });
  const load = vi.spyOn(Route, "useLoaderData").mockReturnValue({
    items: [
      {
        couponId: "coupon-own",
        revision: 1,
        code: "MY-OFFER",
        status: "active",
        discountType: "percent",
        amount: 1000,
        usageLimit: 0,
      },
    ],
    nextOffset: null,
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Seller coupons route has no component");
  }
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
  const render = () =>
    renderToStaticMarkup(
      createElement(RouterContextProvider, {
        router,
        // oxlint-disable-next-line react/no-children-prop
        children: createElement(Screen),
      }),
    );
  const authorized = render();
  expect(authorized).toContain("MY-OFFER");
  expect(authorized).toContain("Save coupon");
  expect(authorized).not.toContain('name="sellerId"');
  expect(authorized).not.toContain('name="marketplaceId"');

  load.mockReturnValue(null);
  const denied = render();
  expect(denied).toContain("Seller coupon access is unavailable for this account.");
  expect(denied).not.toContain("MY-OFFER");
  expect(denied).not.toContain("Save coupon");
});
