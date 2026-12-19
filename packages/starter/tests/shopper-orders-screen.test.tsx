import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { afterEach, expect, it, vi } from "vite-plus/test";
import "./checkout-host-fixture.ts";

afterEach(() => vi.restoreAllMocks());

it("renders a private current-shopper order page without payment data", async () => {
  const { Route } = await import("../src/routes/account.orders.tsx");
  vi.spyOn(Route, "useSearch").mockReturnValue({});
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    identityAvailable: true,
    page: {
      items: [
        {
          orderId: "checkout-" + "a".repeat(64),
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
      orderId: "checkout-" + "a".repeat(64),
      orderNumber: "TC-100",
      status: "processing",
      paymentStatus: "paid",
      fulfillmentStatus: "ready",
      amount: 4600,
      currency: "USD",
      itemCount: 1,
      items: [
        {
          productId: "mug",
          variantId: "mug-blue",
          quantity: 2,
          backorderedQuantity: 1,
          unitAmount: 2300,
        },
      ],
    },
    notes: {
      items: [
        {
          noteId: "b".repeat(64),
          note: "Your parcel is ready for collection.",
          createdAt: "2026-12-18T10:00:00.000Z",
        },
      ],
      nextCursor: `2026-12-18T09:00:00.000Z#${"c".repeat(64)}`,
    },
    downloads: {
      orderId: "checkout-" + "a".repeat(64),
      items: [
        {
          grantId: "download-" + "d".repeat(64),
          fileName: "Product manual.pdf",
          authorizedDownloads: 1,
          downloadLimit: 3,
          expiresAt: null,
          available: true,
        },
      ],
    },
    unavailable: false,
    detailUnavailable: false,
    notesUnavailable: false,
    downloadsUnavailable: false,
  });
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Shopper orders route has no component");
  }

  const html = renderToStaticMarkup(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(Screen),
    }),
  );

  expect(html).toContain("Your orders");
  expect(html).toContain("TC-100");
  expect(html).toContain("mug-blue × 2");
  expect(html).toContain("1 on backorder");
  expect(html).toContain("Back to your orders");
  expect(html).toContain("Messages about this order");
  expect(html).toContain("Your parcel is ready for collection.");
  expect(html).toContain("Download Product manual.pdf");
  expect(html).toContain("/api/downloads/download-" + "d".repeat(64));
  expect(html).toContain("Older messages");
  expect(html).toContain("notesCursor=2026-12-18T09%3A00%3A00.000Z%23");
  expect(html).not.toContain("customerEmail");
  expect(html).not.toContain("authorId");
  expect(html).not.toContain("internal staff note");
  expect(html).not.toContain("stripePaymentIntentId");
});

it("explains that the starter order view follows the current browser identity", async () => {
  const { Route } = await import("../src/routes/account.orders.tsx");
  vi.spyOn(Route, "useSearch").mockReturnValue({});
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    identityAvailable: false,
    page: null,
    detail: null,
    notes: null,
    downloads: null,
    unavailable: false,
    detailUnavailable: false,
    notesUnavailable: false,
    downloadsUnavailable: false,
  });
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Shopper orders route has no component");
  }
  const html = renderToStaticMarkup(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(Screen),
    }),
  );

  expect(html).toContain("No active checkout session");
  expect(html).toContain("Sign-in, cross-device access, profile details, and address management");
  expect(html).toContain("Find a guest order by email");
});
