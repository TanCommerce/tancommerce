import { randomUUID } from "node:crypto";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { op, posFixture, staff, viewer } from "./checkout-fixture.ts";

posFixture.enabled = true;
posFixture.limitedGrants = true;

const cart = { locationId: "store-us", items: [{ variantId: "sand", quantity: 1 }] };

it("allows only granted POS actions without granting CMS administration", async () => {
  expect(
    (await op("tancommerceSearchPosCatalog", { token: viewer, input: { query: "sand" } })).status,
  ).toBe(200);
  const quoted = await op("tancommerceQuotePosCart", {
    token: viewer,
    method: "POST",
    input: cart,
  });
  expect(quoted.status).toBe(200);
  const { version } = z
    .object({ result: z.object({ version: z.hash("sha256") }) })
    .parse(await quoted.json()).result;
  expect(
    (
      await op("tancommerceCompletePosCashSale", {
        token: viewer,
        method: "POST",
        input: { ...cart, quoteVersion: version, requestId: randomUUID(), cashReceived: 2300 },
      })
    ).status,
  ).toBe(403);
  expect(
    (await op("tancommerceListPosOrders", { token: viewer, input: { locationId: "store-us" } }))
      .status,
  ).toBe(403);
  expect(
    (
      await op("tancommerceGetPosOrderReceipt", {
        token: viewer,
        input: { locationId: "store-us", orderId: "missing" },
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await op("tancommerceSendPosOrderReceipt", {
        token: viewer,
        method: "POST",
        input: { locationId: "store-us", orderId: "missing" },
      })
    ).status,
  ).toBe(403);
  expect((await op("tancommerceGetStoreProfileSettings", { token: viewer })).status).toBe(403);
  expect(
    (
      await op("tancommerceQuotePosCart", {
        token: viewer,
        method: "POST",
        input: { ...cart, locationId: "other" },
      })
    ).status,
  ).toBe(403);
  expect(
    (await op("tancommerceGetPosCapabilities", { token: staff, input: { locationId: "store-us" } }))
      .status,
  ).toBe(200);
});

it("requires a separate staff grant for custom amounts", async () => {
  const response = await op("tancommerceQuotePosCart", {
    token: viewer,
    method: "POST",
    input: { locationId: "store-us", items: [], customAmounts: [{ amount: 100 }] },
  });
  expect(response.status).toBe(403);
});
