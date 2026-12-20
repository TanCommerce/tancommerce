import { randomUUID } from "node:crypto";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { addToCart, saveShopperAddress } from "../src/checkout-host.ts";
import {
  cmsOperation,
  createCart,
  origin,
  setCheckoutAdjustmentsResolver,
  setShopperAddressBookResolver,
  setShopperOwnerResolver,
} from "./checkout-host-fixture.ts";

const address = {
  firstName: "Alex",
  lastName: "Asomba",
  address1: "14 Market Road",
  city: "Lagos",
  region: "Lagos",
  postcode: "100001",
  country: "ng",
};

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

it("stores and reads only the current signed-in shopper's saved addresses", async () => {
  setShopperOwnerResolver((request) => {
    const cookie = request.headers.get("cookie");
    return cookie === "store-shopper=alice"
      ? "account:alice"
      : cookie === "store-shopper=bob"
        ? "account:bob"
        : null;
  });

  const saved = await cmsOperation(
    "tancommerceSaveMyAddress",
    { kind: "billing", address },
    "store-shopper=alice",
    "POST",
  );
  expect(saved.status).toBe(200);
  expect(await saved.json()).toMatchObject({ result: { saved: true } });

  const ownAddresses = await cmsOperation("tancommerceGetMyAddresses", {}, "store-shopper=alice");
  expect(ownAddresses.status).toBe(200);
  expect(await ownAddresses.json()).toMatchObject({
    result: {
      configured: true,
      billing: { ...address, country: "NG" },
      shipping: null,
    },
  });

  const cleared = await cmsOperation(
    "tancommerceSaveMyAddress",
    { kind: "billing", address: null },
    "store-shopper=alice",
    "POST",
  );
  expect(cleared.status).toBe(200);
  const afterClear = await cmsOperation("tancommerceGetMyAddresses", {}, "store-shopper=alice");
  expect(await afterClear.json()).toMatchObject({
    result: { configured: true, billing: null, shipping: null },
  });

  const anotherShopper = await cmsOperation("tancommerceGetMyAddresses", {}, "store-shopper=bob");
  expect(anotherShopper.status).toBe(200);
  expect(await anotherShopper.json()).toMatchObject({
    result: { configured: true, billing: null, shipping: null },
  });

  const invalidCountry = await cmsOperation(
    "tancommerceSaveMyAddress",
    { kind: "shipping", address: { ...address, country: "NGA" } },
    "store-shopper=bob",
    "POST",
  );
  expect(invalidCountry.status).toBe(400);

  const tamperedOwner = await cmsOperation(
    "tancommerceSaveMyAddress",
    { owner: "account:alice", kind: "shipping", address },
    "store-shopper=bob",
    "POST",
  );
  expect(tamperedOwner.status).toBe(400);
});

it("rejects cross-origin address writes before calling the CMS operation", async () => {
  const request = new Request(origin + "/account/addresses", {
    method: "POST",
    headers: { origin: "https://attacker.example.test" },
  });
  const response = await saveShopperAddress(request, "billing", address);
  expect(response.status).toBe(403);
});

it("rejects saved-address access for guests and hides host storage failures", async () => {
  const guestCookie = await createCart();
  const guestRead = await cmsOperation("tancommerceGetMyAddresses", {}, guestCookie);
  expect(guestRead.status).toBe(401);

  setShopperOwnerResolver((request) =>
    request.headers.get("cookie") === "store-shopper=alice" ? "account:alice" : null,
  );
  setShopperAddressBookResolver({
    read: () => {
      throw new Error("private database detail");
    },
    save: () => {
      throw new Error("private database detail");
    },
  });
  const unavailable = await cmsOperation("tancommerceGetMyAddresses", {}, "store-shopper=alice");
  expect(unavailable.status).toBe(500);
  expect(await unavailable.text()).not.toContain("private database detail");

  const saveUnavailable = await cmsOperation(
    "tancommerceSaveMyAddress",
    { kind: "billing", address },
    "store-shopper=alice",
    "POST",
  );
  expect(saveUnavailable.status).toBe(500);
  expect(await saveUnavailable.text()).not.toContain("private database detail");
});
