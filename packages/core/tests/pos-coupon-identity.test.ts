import { randomUUID } from "node:crypto";
import { commitDocument, getAs, systemContext } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import {
  op,
  owner,
  posFixture,
  setAdjustments,
  setItem,
  staff,
  viewer,
} from "./checkout-fixture.ts";

posFixture.enabled = true;
posFixture.couponIdentity = true;
posFixture.limitedGrants = true;

const input = {
  locationId: "store-us",
  items: [{ variantId: "sand", quantity: 1 }],
  couponCodes: ["POS-VIP"],
  shopperReference: "verified-first",
};
const quote = (body: object, token = staff) =>
  op("tancommerceQuotePosCart", { token, method: "POST", input: body });
const complete = (body: object) =>
  op("tancommerceCompletePosCashSale", { token: staff, method: "POST", input: body });

async function seedCoupon() {
  await commitDocument("coupon", "pos-vip", {
    code: "POS-VIP",
    status: "active",
    discountType: "percent",
    amount: 1000,
    usageLimitPerUser: 1,
    allowedBillingEmails: [{ email: "first@example.test" }],
    published: false,
  });
  setAdjustments({ shipping: 0, discount: 0, tax: 0 });
}

async function reviewed() {
  const response = await quote(input);
  expect(response.status, await response.clone().text()).toBe(200);
  const body = await response.text();
  expect(body).not.toContain("first@example.test");
  expect(body).not.toContain("shopper:first");
  return z
    .object({ result: z.object({ version: z.string(), payableAmount: z.number() }) })
    .parse(JSON.parse(body)).result;
}

it("uses the verified online shopper identity for coupon usage and idempotent cash sales", async () => {
  await seedCoupon();
  await setItem(owner, "sand", 1);
  const applied = await op("tancommerceApplyCoupon", {
    token: owner,
    method: "POST",
    input: { code: "POS-VIP" },
  });
  expect(applied.status).toBe(200);
  const result = await reviewed();
  expect(result.payableAmount).toBe(2070);
  const sale = {
    ...input,
    quoteVersion: result.version,
    requestId: randomUUID(),
    cashReceived: 2300,
  };
  const response = await complete(sale);
  expect(response.status, await response.clone().text()).toBe(200);
  const receipt = z
    .object({ result: z.object({ orderId: z.string() }) })
    .parse(await response.json()).result;
  expect(await (await complete(sale)).json()).toMatchObject({ result: receipt });
  expect((await complete({ ...sale, shopperReference: "verified-second" })).status).toBe(409);
  expect((await quote(input)).status).toBe(409);
  expect((await op("tancommerceGetCheckoutQuote", { token: owner })).status).toBe(409);
  const order = await getAs(systemContext("Verify POS coupon order"), {
    collection: "order",
    id: receipt.orderId,
  });
  expect(JSON.stringify(order?.doc)).not.toContain("first@example.test");
});

it("rejects unverified references, email substitution, missing grants and stale identities", async () => {
  await seedCoupon();
  expect((await quote(input, viewer)).status).toBe(403);
  expect((await quote({ ...input, shopperReference: "forged" })).status).toBe(409);
  expect((await quote({ ...input, shopperReference: "verified-second" })).status).toBe(409);
  expect((await quote({ ...input, billingEmail: "first@example.test" })).status).toBe(400);
  const { shopperReference: _, ...anonymous } = input;
  expect((await quote(anonymous)).status).toBe(409);
  expect((await quote({ ...input, couponCodes: [] })).status).toBe(409);
  const result = await reviewed();
  posFixture.couponIdentityRevision = true;
  try {
    expect(
      (
        await complete({
          ...input,
          quoteVersion: result.version,
          requestId: randomUUID(),
          cashReceived: 2300,
        })
      ).status,
    ).toBe(409);
  } finally {
    posFixture.couponIdentityRevision = false;
  }
});
