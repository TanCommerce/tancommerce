import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { ShopperAddress } from "tancommerce";
import "./checkout-host-fixture.ts";

afterEach(() => vi.restoreAllMocks());

const billing: ShopperAddress = {
  firstName: "Alex",
  lastName: "Asomba",
  address1: "14 Market Road",
  city: "Lagos",
  country: "NG",
};

async function renderAddresses(result: {
  status: "ready" | "account-required" | "unconfigured" | "unavailable";
  billing: ShopperAddress | null;
  shipping: ShopperAddress | null;
}) {
  const { Route } = await import("../src/routes/account.addresses.tsx");
  vi.spyOn(Route, "useLoaderData").mockReturnValue(result);
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Shopper addresses route has no component");
  }
  return renderToStaticMarkup(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(Screen),
    }),
  );
}

it("renders separate billing and shipping forms without exposing unrelated account data", async () => {
  const html = await renderAddresses({ status: "ready", billing, shipping: null });
  expect(html).toContain("Your addresses");
  expect(html).toContain("Billing address");
  expect(html).toContain("Shipping address");
  expect(html).toContain("Save billing address");
  expect(html).toContain("Clear shipping address");
  expect(html).toContain('value="14 Market Road"');
  expect(html).toContain("Email and sign-in details remain managed by the host.");
  expect(html).not.toContain("stripeCustomerId");
});

it("explains sign-in and missing host storage requirements", async () => {
  const accountRequired = await renderAddresses({
    status: "account-required",
    billing: null,
    shipping: null,
  });
  expect(accountRequired).toContain("Sign in to manage addresses");
  expect(accountRequired).toContain("Guest checkout does not create a reusable address book.");

  const unconfigured = await renderAddresses({
    status: "unconfigured",
    billing: null,
    shipping: null,
  });
  expect(unconfigured).toContain("Address storage is not configured");
  expect(unconfigured).toContain("host application must connect its shopper account store");
});
