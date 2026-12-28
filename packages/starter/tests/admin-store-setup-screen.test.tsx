// @vitest-environment jsdom
import { createAgent } from "@ui-sdk/react/agent";
import { CmsAuthProvider } from "@tanstack/cms-ui-react";
import { normalizeSession } from "@tanstack/cms-core";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import "./checkout-host-fixture.ts";
import { StoreSetupContent } from "../src/routes/admin.store-setup.tsx";

afterEach(cleanup);

it("exposes supported settings, records host-owned gaps, and lets an agent open each destination", async () => {
  const router = createRouter({
    routeTree: createRootRoute(),
    history: createMemoryHistory(),
  });
  const agent = createAgent();
  render(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(StoreSetupContent, {
        revenue: { byCurrency: [{ currency: "USD", sevenDay: 1200, thirtyDay: 2600 }] },
      }),
    }),
  );

  expect(screen.getByRole("heading", { name: "Net order revenue" })).toBeTruthy();
  expect(screen.getByRole("cell", { name: "$12.00" })).toBeTruthy();
  expect(screen.getByRole("cell", { name: "$26.00" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Host configuration still required" })).toBeTruthy();
  expect(screen.getByText(/currency presentation does not convert/i)).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Not available in this starter" })).toBeTruthy();

  expect(screen.getByRole("heading", { name: "Accounts and privacy" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Email" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Integrations and advanced settings" })).toBeTruthy();
  expect(screen.getByText(/no general integration or advanced settings editor/i)).toBeTruthy();

  const actions = [
    ["Manage shipping zones", "/admin/content?collection=shipping_zone"],
    ["Manage shipping methods", "/admin/content?collection=shipping_method"],
    ["Open tax settings", "/admin/tax-settings"],
    ["Manage tax rates", "/admin/tax-rates"],
    ["Configure offline payments", "/admin/offline-payments"],
    ["Check payment provider connections", "/admin/payment-providers"],
    ["Configure checkout privacy notice", "/admin/checkout-privacy"],
    ["Configure guest checkout", "/admin/guest-checkout"],
    ["Configure email identity", "/admin/mail-identity"],
    ["Configure selling countries", "/admin/selling-countries"],
    ["Configure cart navigation", "/admin/cart-navigation"],
    ["Configure placeholder image", "/admin/placeholder-image"],
    ["Configure weight unit", "/admin/weight-unit"],
    ["Configure dimension unit", "/admin/dimension-unit"],
    ["Configure store profile", "/admin/store-profile"],
    ["Configure currency presentation", "/admin/currency-presentation"],
    ["Configure store calendar", "/admin/store-calendar"],
    ["Configure stock display", "/admin/stock-display"],
    ["Configure review policy", "/admin/review-settings"],
  ] as const;

  for (const [label, destinationHref] of actions) {
    const visible = agent.snapshot().filter((entry) => !entry.offPage);
    for (const entry of visible) {
      expect(entry.label, `${entry.component} ${entry.ref} has no accessible name`).toBeTruthy();
    }
    expect(visible.map((entry) => entry.label)).toContain(label);
    const link = screen.getByRole("link", { name: label });
    expect(link.getAttribute("href")).toBe(destinationHref);
    link.addEventListener("click", (event) => event.preventDefault(), { once: true });

    const result = await agent.act({ steps: [{ ref: label, action: "press" }] });
    expect(result.ok, result.error?.message).toBe(true);
    await waitFor(() => expect(link.getAttribute("href")).toBe(destinationHref));
  }
});

it("withholds setup details from a CMS session without content.read", async () => {
  const { Route } = await import("../src/routes/admin.store-setup.tsx");
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    revenue: { byCurrency: [{ currency: "USD", sevenDay: 1200, thirtyDay: 2600 }] },
    low: {
      items: [
        {
          variantId: "private-variant",
          productTitle: "Private inventory",
          sku: "PRIVATE",
          quantity: 1,
        },
      ],
    },
    out: null,
    orders: {
      items: [
        {
          orderId: "private",
          orderNumber: "Private order",
          status: "pending",
          amount: 1000,
          currency: "USD",
        },
      ],
    },
  });
  const session = normalizeSession({
    id: "staff-without-content-read",
    name: "Restricted staff",
    email: "restricted@example.test",
    role: "customer",
    permissions: [],
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Store setup route has no component");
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

  expect(screen.getByRole("heading", { name: /access required/i })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Store setup" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "Net order revenue" })).toBeNull();
  expect(screen.queryByText(/Private inventory/)).toBeNull();
  expect(screen.queryByText("Private order")).toBeNull();
  expect(screen.queryByRole("link", { name: "Manage shipping zones" })).toBeNull();
});

it("previews low stock with actionable report and variant links", () => {
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
  render(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(StoreSetupContent, {
        revenue: { byCurrency: [{ currency: "USD", sevenDay: 1200, thirtyDay: 2600 }] },
        orders: {
          items: [
            {
              orderId: "abc",
              orderNumber: "TC-100",
              status: "processing",
              amount: 1400,
              currency: "USD",
            },
          ],
        },
        stock: {
          low: {
            items: [{ variantId: "variant", productTitle: "Cup", sku: "CUP-1", quantity: 1 }],
          },
          out: null,
        },
      }),
    }),
  );
  expect(screen.getByRole("link", { name: "TC-100" }).getAttribute("href")).toBe(
    "/admin/orders?orderId=abc",
  );
  expect(screen.getByText(/processing.*14.00/)).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Inventory alerts" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Cup (CUP-1)" }).getAttribute("href")).toBe(
    "/admin/edit/product_variant/variant",
  );
  expect(screen.getByText(/1 unit in stock/)).toBeTruthy();
  expect(screen.getByText("Stock preview unavailable.")).toBeTruthy();
  expect(screen.getByRole("link", { name: "View low-stock report" }).getAttribute("href")).toBe(
    "/admin/stock-report?filter=low",
  );
});
