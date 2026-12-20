import { randomUUID } from "node:crypto";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { addToCart } from "../src/checkout-host.ts";
import {
  cmsOperation,
  origin,
  setCheckoutAdjustmentsResolver,
  setShopperOwnerResolver,
} from "./checkout-host-fixture.ts";

it("uses the host account owner across sessions and isolates another shopper", async () => {
  setCheckoutAdjustmentsResolver(() => ({ shipping: 0, discount: 2300, tax: 0 }));
  setShopperOwnerResolver((request) => {
    const cookie = request.headers.get("cookie");
    return cookie === "store-shopper=alice"
      ? "account:alice"
      : cookie === "store-shopper=bob"
        ? "account:bob"
        : null;
  });

  const added = await addToCart(
    new Request(origin + "/checkout/cart", {
      method: "POST",
      headers: { origin, cookie: "store-shopper=alice" },
      body: new URLSearchParams({ variantId: "sand" }),
    }),
  );
  expect(added.status).toBe(303);
  expect(added.headers.get("set-cookie")).toBeNull();

  const quoted = await cmsOperation("tancommerceGetCheckoutQuote", {}, "store-shopper=alice");
  const quote = z
    .object({ result: z.object({ version: z.string() }) })
    .parse(await quoted.json()).result;
  const confirmed = await cmsOperation(
    "tancommerceConfirmCheckout",
    { quoteVersion: quote.version, requestId: randomUUID() },
    "store-shopper=alice",
    "POST",
  );
  const orderId = z.object({ result: z.object({ id: z.string() }) }).parse(await confirmed.json())
    .result.id;

  const ownOrders = await cmsOperation(
    "tancommerceListMyOrders",
    { limit: 25 },
    "store-shopper=alice",
  );
  const ownOrderIds = z
    .object({ result: z.object({ items: z.array(z.object({ orderId: z.string() })) }) })
    .parse(await ownOrders.json())
    .result.items.map(({ orderId: id }) => id);
  expect(ownOrders.status).toBe(200);
  expect(ownOrderIds).toContain(orderId);

  const foreignOrders = await cmsOperation(
    "tancommerceListMyOrders",
    { limit: 25 },
    "store-shopper=bob",
  );
  const foreignOrderIds = z
    .object({ result: z.object({ items: z.array(z.object({ orderId: z.string() })) }) })
    .parse(await foreignOrders.json())
    .result.items.map(({ orderId: id }) => id);
  expect(foreignOrderIds).not.toContain(orderId);

  const foreignOrder = await cmsOperation(
    "tancommerceGetMyOrder",
    { orderId },
    "store-shopper=bob",
  );
  expect(foreignOrder.status).toBe(404);
});

it("does not switch to a guest when host identity resolution fails", async () => {
  setShopperOwnerResolver(() => {
    throw new Error("Host shopper auth is unavailable");
  });

  const added = await addToCart(
    new Request(origin + "/checkout/cart", {
      method: "POST",
      headers: { origin },
      body: new URLSearchParams({ variantId: "sand" }),
    }),
  );

  expect(added.status).toBe(503);
  expect(added.headers.get("set-cookie")).toBeNull();
});
