import { randomUUID } from "node:crypto";
import { commitDocument, getAs, systemContext } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { op, posFixture, setAdjustments, staff, viewer } from "./checkout-fixture.ts";

posFixture.enabled = true;

type ProductFields = {
  productType?: string;
  virtual?: boolean;
  downloadFiles?: Array<{ assetId: string; name: string }>;
};
type VariantFields = {
  virtual?: boolean;
  gtin?: string;
  downloadFiles?: Array<{ assetId: string; name: string }>;
};

async function product(id: string, fields: ProductFields = {}) {
  await commitDocument("product", id, {
    title: id,
    productType: "simple",
    virtual: true,
    published: true,
    ...fields,
  });
}
async function variant(id: string, productId: string, fields: VariantFields = {}) {
  await commitDocument("product_variant", id, {
    product: productId,
    sku: id,
    currency: "USD",
    priceCents: 1200,
    inventory: 3,
    published: true,
    ...fields,
  });
}
const quote = (variantIds: Array<string>, token = staff) =>
  op("tancommerceQuotePosCart", {
    token,
    method: "POST",
    input: {
      locationId: "store-us",
      items: variantIds.map((variantId) => ({ variantId, quantity: 1 })),
    },
  });

it("sells virtual simple products and virtual variations without shipping or downloads", async () => {
  await product("pos-service-simple");
  await variant("pos-service-simple-v", "pos-service-simple", { gtin: "012345678905" });
  await product("pos-service-variable", { productType: "variable", virtual: false });
  await variant("pos-service-virtual-v", "pos-service-variable", { virtual: true });
  await variant("pos-service-physical-v", "pos-service-variable", { virtual: false });
  setAdjustments({ shipping: 0, discount: 0, tax: 0 });
  const search = await op("tancommerceSearchPosCatalog", {
    token: staff,
    input: { query: "pos-service", limit: 10 },
  });
  expect(await search.json()).toMatchObject({
    result: {
      items: expect.arrayContaining([
        expect.objectContaining({ variantId: "pos-service-simple-v" }),
        expect.objectContaining({ variantId: "pos-service-virtual-v" }),
        expect.objectContaining({ variantId: "pos-service-physical-v" }),
      ]),
    },
  });
  const scan = await op("tancommerceScanPosBarcode", {
    token: staff,
    input: { barcode: "012345678905" },
  });
  expect(await scan.json()).toMatchObject({
    result: { status: "matched", item: { variantId: "pos-service-simple-v" } },
  });
  const ids = ["pos-service-simple-v", "pos-service-virtual-v", "pos-service-physical-v"];
  const response = await quote(ids);
  expect(response.status, await response.clone().text()).toBe(200);
  const result = z
    .object({
      result: z.object({
        version: z.string(),
        payableAmount: z.number(),
        shippingRequired: z.boolean(),
      }),
    })
    .parse(await response.json()).result;
  expect(result).toMatchObject({ payableAmount: 3600, shippingRequired: false });
  expect((await quote(ids, viewer)).status).toBe(403);
  const sale = await op("tancommerceCompletePosCashSale", {
    token: staff,
    method: "POST",
    input: {
      locationId: "store-us",
      items: ids.map((variantId) => ({ variantId, quantity: 1 })),
      quoteVersion: result.version,
      requestId: randomUUID(),
      cashReceived: 4000,
    },
  });
  expect(sale.status, await sale.clone().text()).toBe(200);
  const receipt = z
    .object({ result: z.object({ orderId: z.string(), changeAmount: z.number() }) })
    .parse(await sale.json()).result;
  expect(receipt.changeAmount).toBe(400);
  const order = await getAs(systemContext("Verify virtual POS sale"), {
    collection: "order",
    id: receipt.orderId,
  });
  expect(order?.doc).toMatchObject({ salesChannel: "pos", paymentStatus: "paid", amount: 3600 });
  const stock = await getAs(systemContext("Verify virtual POS stock"), {
    collection: "product_variant",
    id: "pos-service-virtual-v",
  });
  expect(stock?.doc.inventory).toBe(2);
});

it("excludes downloadable products from lookup and rejects their checkout", async () => {
  const files = [{ assetId: "private-asset", name: "Guide" }];
  await product("pos-download-simple", { downloadFiles: files });
  await variant("pos-download-simple-v", "pos-download-simple", { gtin: "012345678905" });
  await product("pos-download-variable", { productType: "variable" });
  await variant("pos-download-variable-v", "pos-download-variable", {
    virtual: true,
    downloadFiles: files,
  });
  setAdjustments({ shipping: 0, discount: 0, tax: 0 });
  const search = await op("tancommerceSearchPosCatalog", {
    token: staff,
    input: { query: "pos-download", limit: 10 },
  });
  expect(await search.json()).toMatchObject({ result: { items: [], hasMore: false } });
  const scan = await op("tancommerceScanPosBarcode", {
    token: staff,
    input: { barcode: "012345678905" },
  });
  expect(await scan.json()).toMatchObject({ result: { status: "not_found" } });
  expect((await quote(["pos-download-simple-v"])).status).toBe(409);
  expect((await quote(["pos-download-variable-v"])).status).toBe(409);
});
