import { randomUUID } from "node:crypto";
import { z } from "zod";
import { afterEach, expect, it } from "vite-plus/test";
import { op, posFixture, staff, viewer } from "./checkout-fixture.ts";

posFixture.enabled = true;

afterEach(() => {
  posFixture.cashCurrency = "USD";
});

const capabilities = (token: string, locationId: string) =>
  op("tancommerceGetPosCapabilities", { token, input: { locationId } });

const quote = () =>
  op("tancommerceQuotePosCart", {
    token: staff,
    method: "POST",
    input: { locationId: "store-us", items: [{ variantId: "sand", quantity: 1 }] },
  });

it("reports only supported online cash and requires location authorization", async () => {
  expect((await capabilities(viewer, "store-us")).status).toBe(403);
  expect((await capabilities(staff, "other")).status).toBe(403);
  const result = await capabilities(staff, "store-us");
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({
    result: {
      country: "US",
      cashCurrency: "USD",
      connectivity: "online_required",
      tenders: {
        cash: { supported: true },
        card: { supported: false, reason: "POS_CARD_UNSUPPORTED" },
      },
      printing: "host_managed",
    },
  });
});

it("rejects missing cash policy and a cart in another currency before sale", async () => {
  posFixture.cashCurrency = null;
  expect((await capabilities(staff, "store-us")).status).toBe(409);
  expect((await quote()).status).toBe(409);
  posFixture.cashCurrency = "EUR";
  expect((await capabilities(staff, "store-us")).status).toBe(200);
  const response = await quote();
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({
    error: { details: { reason: "POS_CURRENCY_UNSUPPORTED" } },
  });
});

it("rechecks the location currency before completing a reviewed sale", async () => {
  const response = await quote();
  const { version } = z
    .object({ result: z.object({ version: z.hash("sha256") }) })
    .parse(await response.json()).result;
  posFixture.cashCurrency = "EUR";
  const sale = await op("tancommerceCompletePosCashSale", {
    token: staff,
    method: "POST",
    input: {
      locationId: "store-us",
      items: [{ variantId: "sand", quantity: 1 }],
      quoteVersion: version,
      requestId: randomUUID(),
      cashReceived: 2300,
    },
  });
  expect(sale.status).toBe(409);
});
