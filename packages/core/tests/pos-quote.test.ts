import { randomUUID } from "node:crypto";
import { commitDocument, getAs, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import { expect, it } from "vite-plus/test";
import {
  confirm,
  getQuoteVersion,
  op,
  posFixture,
  resolveAdjustment,
  setAdjustments,
  setItem,
  owner,
  staff,
  viewer,
} from "./checkout-fixture.ts";

posFixture.enabled = true;

const input = {
  locationId: "store-us",
  items: [{ variantId: "sand", quantity: 2 }],
  couponCodes: [] as Array<string>,
};

function quote(token: string, body = input) {
  return op("tancommerceQuotePosCart", { token, method: "POST", input: body });
}

it("prices an authorized in-person cart using server prices and location tax", async () => {
  setAdjustments({ shipping: 0, discount: 0, tax: 230 });
  const response = await quote(staff);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    result: {
      currency: "USD",
      subtotal: 4600,
      payableAmount: 4830,
      shippingRequired: false,
      items: [{ variantId: "sand", quantity: 2, unitAmount: 2300 }],
      adjustments: { shipping: 0, tax: 230 },
    },
  });
  expect(resolveAdjustment).toHaveBeenCalledWith(
    expect.objectContaining({
      billingDestination: { country: "US", city: "New York" },
      checkoutDestination: { country: "US", city: "New York" },
      items: [expect.objectContaining({ requiresShipping: false, unitAmount: 2300 })],
    }),
  );
});

it("denies unauthorized locations, forged prices and unavailable products", async () => {
  expect((await quote(viewer)).status).toBe(403);
  expect((await quote(staff, { ...input, locationId: "another-store" })).status).toBe(403);
  expect(
    (
      await op("tancommerceQuotePosCart", {
        token: staff,
        method: "POST",
        input: { ...input, unitAmount: 1 },
      })
    ).status,
  ).toBe(400);
  expect(
    (await quote(staff, { ...input, items: [{ variantId: "sand", quantity: 99 }] })).status,
  ).toBe(409);
  await commitDocument("product", "pos-hidden", {
    title: "Hidden",
    posVisible: false,
    published: true,
  });
  await commitDocument("product_variant", "pos-hidden-v", {
    product: "pos-hidden",
    sku: "hidden",
    currency: "USD",
    priceCents: 100,
    inventory: 3,
    published: true,
  });
  expect(
    (await quote(staff, { ...input, items: [{ variantId: "pos-hidden-v", quantity: 1 }] })).status,
  ).toBe(409);
  expect((await quote(staff, { ...input, items: [...input.items, ...input.items] })).status).toBe(
    400,
  );
});

it("fails closed when location tax is unavailable", async () => {
  setAdjustments(null);
  expect((await quote(staff)).status).toBe(409);
});

it("completes cash once, records change and attribution, and consumes shared stock", async () => {
  setAdjustments({ shipping: 0, discount: 0, tax: 230 });
  const reviewed = await quote(staff);
  const body = await reviewed.json();
  const { version } = z
    .object({ result: z.object({ version: z.hash("sha256") }) })
    .parse(body).result;
  const sale = {
    ...input,
    quoteVersion: version,
    requestId: randomUUID(),
    cashReceived: 5000,
  };
  const complete = () =>
    op("tancommerceCompletePosCashSale", { token: staff, method: "POST", input: sale });
  const response = await complete();
  expect(response.status).toBe(200);
  const result = z
    .object({
      result: z.object({ orderId: z.string(), changeAmount: z.number(), status: z.string() }),
    })
    .parse(await response.json()).result;
  expect(result).toMatchObject({ status: "completed", changeAmount: 170 });
  expect(await (await complete()).json()).toMatchObject({ result });
  expect(
    (
      await op("tancommerceCompletePosCashSale", {
        token: staff,
        method: "POST",
        input: { ...sale, cashReceived: 6000 },
      })
    ).status,
  ).toBe(409);
  expect(
    (
      await op("tancommerceCompletePosCashSale", {
        token: staff,
        method: "POST",
        input: { ...sale, items: [{ variantId: "sand", quantity: 1 }] },
      })
    ).status,
  ).toBe(409);
  const system = systemContext("Verify POS cash sale");
  const order = await getAs(system, { collection: "order", id: result.orderId });
  expect(order?.doc).toMatchObject({
    salesChannel: "pos",
    paymentStatus: "paid",
    amount: 4830,
    posCash: {
      locationId: "store-us",
      cashierId: "staff",
      receivedAmount: 5000,
      changeAmount: 170,
    },
  });
  const paidAt = z.iso.datetime().parse(order?.doc.paidAt);
  expect(paidAt).toBe(order?.doc.placedAt);
  const variant = await getAs(system, { collection: "product_variant", id: "sand" });
  expect(variant?.doc.inventory).toBe(2);
});

it("rejects stale quotes, insufficient cash and unauthorized cash completion without an order", async () => {
  const response = await quote(staff);
  const { version } = z
    .object({ result: z.object({ version: z.hash("sha256") }) })
    .parse(await response.json()).result;
  const sale = { ...input, quoteVersion: version, requestId: randomUUID(), cashReceived: 4599 };
  const complete = (token: string, body = sale) =>
    op("tancommerceCompletePosCashSale", { token, method: "POST", input: body });
  expect((await complete(viewer)).status).toBe(403);
  expect((await complete(staff)).status).toBe(409);
  setAdjustments({ shipping: 0, discount: 0, tax: 100 });
  expect((await complete(staff, { ...sale, cashReceived: 5000 })).status).toBe(409);
  const variant = await getAs(systemContext("Verify failed POS sale"), {
    collection: "product_variant",
    id: "sand",
  });
  expect(variant?.doc.inventory).toBe(4);
});

it("applies server coupon rules and rejects coupons requiring shopper identity", async () => {
  const system = systemContext("Configure POS coupon fixtures");
  await commitDocument("coupon", "pos-ten", {
    code: "pos-ten",
    status: "active",
    discountType: "percent",
    amount: 1000,
    published: false,
  });
  await commitDocument("coupon", "pos-private", {
    code: "pos-private",
    status: "active",
    discountType: "percent",
    amount: 1000,
    usageLimitPerUser: 1,
    published: false,
  });
  const discounted = await quote(staff, { ...input, couponCodes: ["pos-ten"] });
  expect(discounted.status).toBe(200);
  expect(await discounted.json()).toMatchObject({
    result: { adjustments: { discount: 460 }, payableAmount: 4140 },
  });
  expect((await quote(staff, { ...input, couponCodes: ["pos-private"] })).status).toBe(409);
  expect((await getAs(system, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    4,
  );
});

it("allows only one cash sale for a limited coupon", async () => {
  await commitDocument("coupon", "pos-once", {
    code: "pos-once",
    status: "active",
    discountType: "percent",
    amount: 1000,
    usageLimit: 1,
    published: false,
  });
  const cart = { ...input, couponCodes: ["pos-once"] };
  const response = await quote(staff, cart);
  const { version } = z
    .object({ result: z.object({ version: z.hash("sha256") }) })
    .parse(await response.json()).result;
  const results = await Promise.all(
    [randomUUID(), randomUUID()].map((requestId) =>
      op("tancommerceCompletePosCashSale", {
        token: staff,
        method: "POST",
        input: { ...cart, requestId, quoteVersion: version, cashReceived: 4140 },
      }),
    ),
  );
  expect(results.map(({ status }) => status).sort((a, b) => a - b)).toEqual([200, 409]);
  expect(
    (
      await getAs(systemContext("Verify limited coupon stock"), {
        collection: "product_variant",
        id: "sand",
      })
    )?.doc.inventory,
  ).toBe(2);
});

it("serializes a POS cash sale against an online reservation of the same stock", async () => {
  expect((await setItem(owner, "sand", 4)).status).toBe(200);
  const onlineVersion = await getQuoteVersion(owner);
  const posResponse = await quote(staff);
  const { version } = z
    .object({ result: z.object({ version: z.hash("sha256") }) })
    .parse(await posResponse.json()).result;
  const results = await Promise.all([
    confirm(owner, onlineVersion, randomUUID()),
    op("tancommerceCompletePosCashSale", {
      token: staff,
      method: "POST",
      input: { ...input, quoteVersion: version, requestId: randomUUID(), cashReceived: 4600 },
    }),
  ]);
  expect(results.map(({ status }) => status).sort((a, b) => a - b)).toEqual([200, 409]);
});

it("rejects custom amounts when the host has not enabled them", async () => {
  const response = await op("tancommerceQuotePosCart", {
    token: staff,
    method: "POST",
    input: { locationId: "store-us", items: [], customAmounts: [{ amount: 100 }] },
  });
  expect(response.status).toBe(409);
});
