import { randomUUID } from "node:crypto";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { CmsApiError, createCmsClient } from "@tanstack/cms-client";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument, getAs, systemContext } from "@tanstack/cms-core/server";
import { createPostgresStorage } from "@tanstack/cms-store-postgres";
import { createPglitePool } from "@tanstack/cms-store-postgres/pglite";
import { expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";

it("routes marketplace checkout through registered CMS operations", async () => {
  const definition = createTancommerceDefinition({ cart: true });
  const lockForCheckout = vi.fn(async () => {});
  const pool = createPglitePool();
  let sharedOrderId: string | undefined;
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    storage: createPostgresStorage({ pool }),
    events: { dispatch: "manual" },
    plugins: [
      tancommerce({
        definition,
        resolveCartOwner: (request) =>
          request.headers.get("cookie") === "shopper=one" ? "owner-one" : null,
        marketplace: {
          lockForCheckout,
          policyManagement: {
            marketplaceId: "market-a",
            initialPolicy: {
              defaultCommissionBps: 3000,
              feeBearer: "platform",
              routing: "payment",
            },
            authorize: async ({ session }) => session.user?.id === "market-admin",
            resolveSellerIdentity: async ({ sellerId }) =>
              ["seller-a", "seller-b"].includes(sellerId) ? "a".repeat(64) : null,
          },
          resolve: async ({ items }) => ({
            marketplaceId: "market-a",
            policyRevision: "policy-v1",
            defaultCommissionBps: 3000,
            feeBearer: "platform",
            routing: "payment",
            lines: items.map((item) => ({
              variantId: item.variantId,
              sellerId: `seller-${item.variantId}`,
              ...(item.variantId === "a" && {
                productVendorFixedCommission: { currency: "USD", amount: 900 },
              }),
            })),
            discounts: [],
          }),
        },
        marketplaceSellerView: {
          resolveSellerId: async ({ session }) =>
            session.user?.id === "market-seller-a"
              ? "seller-a"
              : session.user?.id === "market-seller-b"
                ? "seller-b"
                : session.user?.id === "market-seller-c"
                  ? "seller-c"
                  : null,
          listAuthorizedOrders: async () => ({
            // Deliberately over-discover an order to verify that each result is rechecked.
            orderIds: [sharedOrderId].filter((id): id is string => Boolean(id)),
            nextCursor: null,
          }),
          authorize: async ({ session, sellerId }) => session.user?.id === `market-${sellerId}`,
        },
      }),
    ],
    auth: {
      getUser: ({ request }) =>
        request?.headers.get("cookie") === "staff=one"
          ? {
              id: "market-admin",
              name: "Marketplace admin",
              email: "admin@example.test",
              role: "admin",
            }
          : request?.headers.get("cookie") === "other-staff=one"
            ? {
                id: "other-staff",
                name: "Other staff",
                email: "other@example.test",
                role: "admin",
              }
            : request?.headers.get("cookie") === "seller-a=one"
              ? {
                  id: "market-seller-a",
                  name: "Seller A",
                  email: "seller-a@example.test",
                  role: "editor",
                }
              : request?.headers.get("cookie") === "seller-b=one"
                ? {
                    id: "market-seller-b",
                    name: "Seller B",
                    email: "seller-b@example.test",
                    role: "editor",
                  }
                : request?.headers.get("cookie") === "seller-c=one"
                  ? {
                      id: "market-seller-c",
                      name: "Seller C",
                      email: "seller-c@example.test",
                      role: "editor",
                    }
                  : null,
    },
  });
  const origin = "https://store.example";
  const call = (
    name: string,
    input: Record<string, string | number | undefined | { currency: string; amount: number }>,
    method: "GET" | "POST",
    cookie = "shopper=one",
  ) => {
    const url = new URL(`/api/cms/v1/ops/${name}`, origin);
    if (method === "GET") {
      url.searchParams.set("input", JSON.stringify(input));
    }
    const headers = { cookie, origin, "content-type": "application/json" };
    const request =
      method === "POST"
        ? new Request(url, { method: "POST", headers, body: JSON.stringify(input) })
        : new Request(url, { method: "GET", headers });
    return createCmsApiHandler()(request);
  };
  const client = (cookie: string) =>
    createCmsClient({
      baseUrl: origin,
      fetch: (input, init) => {
        const request = new Request(input, init);
        const headers = new Headers(request.headers);
        headers.set("cookie", cookie);
        headers.set("origin", origin);
        return createCmsApiHandler()(new Request(request, { headers }));
      },
    });
  try {
    await commitDocument("product", "product", { title: "Product", published: true });
    await commitDocument("product_variant", "a", {
      product: "product",
      sku: "A",
      priceCents: 1000,
      currency: "USD",
      inventory: 5,
      published: true,
    });
    await commitDocument("product_variant", "b", {
      product: "product",
      sku: "B",
      priceCents: 1000,
      currency: "USD",
      inventory: 5,
      published: true,
    });
    expect(
      (await call("tancommerceSetCartItem", { variantId: "a", quantity: 1 }, "POST")).status,
    ).toBe(200);
    expect(
      (await call("tancommerceSetCartItem", { variantId: "b", quantity: 1 }, "POST")).status,
    ).toBe(200);
    expect(
      (
        await call(
          "tancommerceSetMarketplaceSeller",
          { sellerId: "seller-client-substitution", expectedRevision: 0, status: "active" },
          "POST",
          "staff=one",
        )
      ).status,
    ).not.toBe(200);
    expect(
      (
        await call(
          "tancommerceSetMarketplaceSeller",
          { sellerId: "seller-a", expectedRevision: 0, status: "active" },
          "POST",
          "other-staff=one",
        )
      ).status,
    ).not.toBe(200);
    expect(
      (
        await call(
          "tancommerceSetMarketplaceSeller",
          {
            sellerId: "seller-a",
            expectedRevision: 0,
            status: "active",
            commissionOverrideBps: 0,
          },
          "POST",
          "staff=one",
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await call(
          "tancommerceSetMarketplaceSeller",
          {
            sellerId: "seller-b",
            expectedRevision: 0,
            status: "active",
            vendorFixedCommissionOverride: { currency: "USD", amount: 800 },
          },
          "POST",
          "staff=one",
        )
      ).status,
    ).toBe(200);
    expect(
      (await call("tancommerceGetCheckoutQuote", { productCommissionBps: 0 }, "GET")).status,
    ).not.toBe(200);
    const response = await call("tancommerceGetCheckoutQuote", {}, "GET");
    const raw: unknown = await response.json();
    expect(JSON.stringify(raw)).not.toContain("seller-a");
    const quote = z.object({ result: z.object({ version: z.string() }) }).parse(raw).result;
    const policyUpdate = await call(
      "tancommerceSetMarketplacePolicy",
      {
        expectedRevision: 0,
        defaultCommissionBps: 2000,
        defaultVendorFixedCommission: { currency: "USD", amount: 750 },
        feeBearer: "platform",
        routing: "payment",
      },
      "POST",
      "staff=one",
    );
    expect(policyUpdate.status).toBe(200);
    expect(
      (
        await call(
          "tancommerceSetMarketplacePolicy",
          {
            expectedRevision: 0,
            defaultCommissionBps: 1000,
            feeBearer: "platform",
            routing: "payment",
          },
          "POST",
          "staff=one",
        )
      ).status,
    ).not.toBe(200);
    const staleConfirmation = await call(
      "tancommerceConfirmCheckout",
      { quoteVersion: quote.version, requestId: randomUUID() },
      "POST",
    );
    expect(staleConfirmation.status).not.toBe(200);
    const refreshed = z
      .object({ result: z.object({ version: z.string() }) })
      .parse(await (await call("tancommerceGetCheckoutQuote", {}, "GET")).json()).result;
    const confirmation = await call(
      "tancommerceConfirmCheckout",
      { quoteVersion: refreshed.version, requestId: randomUUID() },
      "POST",
    );
    expect(confirmation.status).toBe(200);
    const attemptId = z
      .object({ result: z.object({ id: z.string() }) })
      .parse(await confirmation.json()).result.id;
    const attempt = await getAs(systemContext("inspect marketplace checkout"), {
      collection: "checkout_attempt",
      id: attemptId,
    });
    if (!attempt) {
      throw new Error("Marketplace checkout attempt was not stored");
    }
    expect(attempt?.doc.marketplaceAllocation).toMatchObject({
      marketplaceId: "market-a",
      policyRevision: "1",
      sellers: [
        { sellerId: "seller-a", amount: 900 },
        { sellerId: "seller-b", amount: 800 },
      ],
      ranges: [
        { lineId: "a", vendorFixedCommissionAmount: 900, commission: 100 },
        { lineId: "b", vendorFixedCommissionAmount: 800, commission: 200 },
      ],
    });
    const attemptQuote = z
      .object({
        payableAmount: z.int().positive(),
        currency: z.string().regex(/^[A-Z]{3}$/),
        items: z.array(z.unknown()),
      })
      .parse(attempt.doc.quote);
    await commitDocument(
      "checkout_attempt",
      attemptId,
      { ...attempt.doc, paymentStatus: "paid", reservationState: "consumed" },
      {
        ctx: systemContext("prepare seller-view acceptance order"),
        expectedRevision: z.int().positive().parse(attempt.doc._revision),
        expectedPendingVersion: 0,
      },
    );
    await commitDocument(
      "order",
      attemptId,
      {
        orderNumber: attemptId,
        checkoutAttemptId: attemptId,
        amount: attemptQuote.payableAmount,
        currency: attemptQuote.currency,
        items: attemptQuote.items,
        fulfillmentStatus: "ready",
        status: "paid",
        paymentStatus: "paid",
        published: false,
      },
      {
        ctx: systemContext("prepare seller-view acceptance order"),
        expectedRevision: 0,
        expectedPendingVersion: 0,
      },
    );
    sharedOrderId = attemptId;

    const readSellerOrder = async (cookie: string, sellerId?: string) => {
      const input = { orderId: attemptId, sellerId };
      const response = await call("tancommerceGetSellerOrder", input, "GET", cookie);
      const body = await response.json();
      return { response, body };
    };
    const sellerAOrder = await readSellerOrder("seller-a=one");
    expect(sellerAOrder.response.status).toBe(200);
    expect(sellerAOrder.body).toMatchObject({
      result: {
        sellerId: "seller-a",
        sellerShare: 900,
        lines: [{ lineId: "a", quantity: 1 }],
      },
    });
    expect(JSON.stringify(sellerAOrder.body)).not.toContain('"lineId":"b"');
    const sellerAResult = z.object({ result: z.unknown() }).parse(sellerAOrder.body).result;
    const typedSellerAOrder = await client("seller-a=one").call("tancommerceGetSellerOrder", {
      orderId: attemptId,
    });
    expect(typedSellerAOrder).toEqual(sellerAResult);

    const sellerBOrder = await readSellerOrder("seller-b=one");
    expect(sellerBOrder.response.status).toBe(200);
    expect(sellerBOrder.body).toMatchObject({
      result: {
        sellerId: "seller-b",
        sellerShare: 800,
        lines: [{ lineId: "b", quantity: 1 }],
      },
    });
    const sellerBResult = z.object({ result: z.unknown() }).parse(sellerBOrder.body).result;
    expect(
      await client("seller-b=one").call("tancommerceGetSellerOrder", { orderId: attemptId }),
    ).toEqual(sellerBResult);
    const substitutedSeller = await readSellerOrder("seller-a=one", "seller-b");
    expect(substitutedSeller.response.status).toBe(403);
    expect(substitutedSeller.body).toMatchObject({ error: { code: "FORBIDDEN" } });
    await expect(
      client("seller-a=one").call("tancommerceGetSellerOrder", {
        orderId: attemptId,
        sellerId: "seller-b",
      }),
    ).rejects.toBeInstanceOf(CmsApiError);

    const unauthorizedSellerOrder = await call(
      "tancommerceGetSellerOrder",
      { orderId: attemptId },
      "GET",
      "seller-c=one",
    );
    expect(unauthorizedSellerOrder.status).toBe(404);
    const overDiscoveredSellerOrders = await call(
      "tancommerceListSellerOrders",
      { limit: 10 },
      "GET",
      "seller-c=one",
    );
    expect(overDiscoveredSellerOrders.status).toBe(200);
    expect(await overDiscoveredSellerOrders.json()).toMatchObject({
      result: { items: [], nextCursor: null },
    });
    const sellerAList = await call(
      "tancommerceListSellerOrders",
      { limit: 10 },
      "GET",
      "seller-a=one",
    );
    const sellerAListBody = await sellerAList.json();
    expect(sellerAListBody).toMatchObject({
      result: {
        items: [
          {
            orderId: attemptId,
            sellerId: "seller-a",
            sellerShare: 900,
            lines: [{ lineId: "a", quantity: 1 }],
          },
        ],
        nextCursor: null,
      },
    });
    const sellerAListResult = z.object({ result: z.unknown() }).parse(sellerAListBody).result;
    expect(await client("seller-a=one").call("tancommerceListSellerOrders", { limit: 10 })).toEqual(
      sellerAListResult,
    );
    expect(lockForCheckout).toHaveBeenCalledTimes(2);
    expect(
      (await call("tancommerceStartCheckout", { checkoutId: attemptId }, "POST")).status,
    ).not.toBe(200);
    expect((await call("tancommerceGetCheckoutQuote", {}, "GET", "other=person")).status).not.toBe(
      200,
    );
  } finally {
    await closeStore();
    await pool.end();
  }
}, 20_000);
