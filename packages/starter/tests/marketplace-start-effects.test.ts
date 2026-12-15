// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms, normalizeSession } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument, getAs, systemContext } from "@tanstack/cms-core/server";
import { createPostgresStorage } from "@tanstack/cms-store-postgres";
import { createPglitePool } from "@tanstack/cms-store-postgres/pglite";
import { CmsAuthProvider } from "@tanstack/cms-ui-react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement } from "react";
import type { ComponentType } from "react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { createTancommerceDefinition, tancommerce } from "tancommerce";
import type { TanCommerceOptions } from "tancommerce";

const origin = "https://store.example.test";
const checkoutId = `checkout-${"f".repeat(64)}`;
const staffSession = normalizeSession({
  id: "admin",
  name: "Admin",
  email: "admin@example.test",
  role: "admin",
});
let pool: ReturnType<typeof createPglitePool>;

const marketplaceRecovery: NonNullable<TanCommerceOptions["marketplaceRecovery"]> = {
  listAuthorizedTargets: async ({ session, kind }) =>
    session.user?.id === "admin" && kind === "fulfillment"
      ? { targetIds: [checkoutId], nextCursor: null }
      : { targetIds: [], nextCursor: null },
  authorize: async ({ session, checkoutId: targetId }) =>
    session.user?.id === "admin" && targetId === checkoutId,
};

beforeEach(async () => {
  const definition = createTancommerceDefinition({ cart: true });
  pool = createPglitePool();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    storage: createPostgresStorage({ pool }),
    events: { dispatch: "manual" },
    security: { allowedOrigins: [origin] },
    plugins: [
      tancommerce({
        definition,
        resolveCartOwner: () => null,
        marketplaceRecovery,
      }),
    ],
    auth: {
      getUser: ({ request }) =>
        request?.headers.get("cookie") === "test-staff=admin"
          ? {
              id: "admin",
              name: "Admin",
              email: "admin@example.test",
              role: "admin",
            }
          : null,
    },
  });
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await closeStore();
  await pool.end();
});

function cmsFetch() {
  const handler = createCmsApiHandler();
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : "url" in input ? input.url : input.toString();
    const headers = new Headers(init?.headers);
    headers.set("origin", origin);
    headers.set("cookie", "test-staff=admin");
    return handler(
      new Request(new URL(url, origin), {
        method: init?.method,
        headers,
        body: init?.body,
      }),
    );
  });
}

function renderStartRoute(component: ComponentType) {
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
  render(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(CmsAuthProvider, {
        initialSession: staffSession,
        // oxlint-disable-next-line react/no-children-prop
        children: createElement(component),
      }),
    }),
  );
}

it("runs marketplace fulfillment recovery from Start and persists one stock allocation", async () => {
  const { Route } = await import("../src/routes/admin.marketplace-recovery.tsx");
  const version = createHash("sha256").update("start-recovery-quote").digest("hex");
  await commitDocument(
    "checkout_attempt",
    checkoutId,
    {
      cartKey: "shop:start-recovery-owner",
      expiresAt: Date.now() + 60_000,
      paymentStatus: "paid",
      reservationState: "released",
      variantIds: ["sand"],
      quote: {
        version,
        currency: "USD",
        subtotal: 700,
        payableAmount: 700,
        items: [{ variantId: "sand", quantity: 1, unitAmount: 700, currency: "USD" }],
        adjustments: { shipping: 0, discount: 0, tax: 0 },
      },
      marketplaceEnabled: true,
      completedEffects: ["payment", "reservation"],
      published: false,
    },
    { ctx: systemContext("seed Start marketplace recovery") },
  );
  await commitDocument(
    "order",
    checkoutId,
    {
      orderNumber: checkoutId,
      checkoutAttemptId: checkoutId,
      amount: 700,
      currency: "USD",
      items: [{ variantId: "sand", quantity: 1 }],
      fulfillmentStatus: "exception",
      status: "paid",
      paymentStatus: "paid",
      published: false,
    },
    { ctx: systemContext("seed Start marketplace recovery order") },
  );
  await commitDocument(
    "product_variant",
    "sand",
    {
      sku: "START-SAND",
      priceCents: 700,
      currency: "USD",
      trackInventory: true,
      inventory: 1,
      isActive: true,
      published: false,
    },
    { ctx: systemContext("seed Start marketplace recovery inventory") },
  );

  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session: staffSession });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    items: [
      {
        orderId: checkoutId,
        checkoutId,
        fulfillmentStatus: "exception",
      },
    ],
    nextCursor: null,
  });
  vi.spyOn(Route, "useSearch").mockReturnValue({ kind: "fulfillment" });
  const fetchMock = cmsFetch();
  vi.stubGlobal("fetch", fetchMock);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Marketplace recovery route has no component");
  }
  renderStartRoute(Screen);
  fireEvent.click(
    screen.getByRole("button", {
      name: `Retry fulfillment recovery for checkout ${checkoutId}`,
    }),
  );

  await waitFor(
    () => expect(screen.getByRole("status").textContent).toBe("Marketplace recovery ready."),
    { timeout: 10_000 },
  );
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/cms/v1/ops/tancommerceRetryMarketplaceRecovery",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ kind: "fulfillment", targetId: checkoutId }),
    }),
  );
  expect(
    await getAs(systemContext("verify Start marketplace fulfillment recovery"), {
      collection: "order",
      id: checkoutId,
    }),
  ).toMatchObject({ doc: { fulfillmentStatus: "ready" } });
  expect(
    await getAs(systemContext("verify Start marketplace stock allocation"), {
      collection: "product_variant",
      id: "sand",
    }),
  ).toMatchObject({ doc: { inventory: 0 } });
  expect(
    await getAs(systemContext("verify Start recovery attempt checkpoint"), {
      collection: "checkout_attempt",
      id: checkoutId,
    }),
  ).toMatchObject({
    doc: {
      reservationState: "consumed",
      completedEffects: ["payment", "order", "reservation", "inventory:sand"],
    },
  });
}, 20_000);
