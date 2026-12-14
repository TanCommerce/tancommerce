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
}, 30_000);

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
