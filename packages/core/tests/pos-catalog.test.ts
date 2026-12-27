import { commitDocument, getAs, publicContext } from "@tanstack/cms-core/server";
import { readCatalogProduct } from "../src/catalog.ts";
import { expect, it } from "vite-plus/test";
import { op, staff, viewer } from "./checkout-fixture.ts";

async function product(
  id: string,
  fields: {
    posVisible?: boolean;
    published?: boolean;
    catalogVisibility?: string;
    productType?: string;
    externalUrl?: string;
  } = {},
) {
  await commitDocument("product", id, {
    title: id,
    productType: "simple",
    published: true,
    ...fields,
  });
}

async function variant(
  id: string,
  parent: string,
  fields: { gtin?: string; published?: boolean } = {},
) {
  await commitDocument("product_variant", id, {
    product: parent,
    sku: id,
    currency: "USD",
    priceCents: 1200,
    inventory: 2,
    published: true,
    ...fields,
  });
}

const search = (token?: string) =>
  op("tancommerceSearchPosCatalog", { token, input: { query: "pos-test", limit: 10 } });
const scan = (barcode: string, token = staff) =>
  op("tancommerceScanPosBarcode", { token, input: { barcode } });

it("restricts POS lookup to staff and honors independent product visibility", async () => {
  await product("pos-test-online-hidden", { catalogVisibility: "hidden" });
  await product("pos-test-pos-hidden", { posVisible: false });
  await product("pos-test-draft", { published: false });
  await product("pos-test-external", {
    productType: "external",
    externalUrl: "https://example.com/product",
  });
  await variant("pos-test-visible-v", "pos-test-online-hidden", { gtin: "012345678905" });
  await variant("pos-test-hidden-v", "pos-test-pos-hidden", { gtin: "012345678906" });
  await variant("pos-test-draft-v", "pos-test-draft");
  await variant("pos-test-external-v", "pos-test-external");
  await variant("pos-test-unpublished-v", "pos-test-online-hidden", { published: false });
  expect(await readCatalogProduct("pos-test-online-hidden")).not.toBeNull();
  expect(await readCatalogProduct("pos-test-pos-hidden")).not.toBeNull();
  const publicProduct = await getAs(publicContext(), {
    collection: "product",
    id: "pos-test-pos-hidden",
  });
  expect(publicProduct?.doc.posVisible).toBeUndefined();
  expect((await search()).status).toBe(403);
  expect((await search(viewer)).status).toBe(403);
  expect((await scan("012345678905", viewer)).status).toBe(403);
  const result = await search(staff);
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({
    result: {
      items: [
        { productId: "pos-test-online-hidden", variantId: "pos-test-visible-v", amount: 1200 },
      ],
      hasMore: false,
    },
  });
  expect(await (await scan("012345678905")).json()).toMatchObject({
    result: { status: "matched", item: { variantId: "pos-test-visible-v" } },
  });
  expect(await (await scan("012345678906")).json()).toMatchObject({
    result: { status: "not_found" },
  });
});

it("rejects invalid scans and reports duplicate barcodes without choosing a product", async () => {
  await product("pos-test-one");
  await product("pos-test-two");
  await variant("pos-test-one-v", "pos-test-one", { gtin: "012345678905" });
  await variant("pos-test-two-v", "pos-test-two", { gtin: "012345678905" });
  expect((await scan("not-a-barcode")).status).toBe(400);
  expect(await (await scan("012345678905")).json()).toMatchObject({
    result: { status: "ambiguous" },
  });
  const limited = await op("tancommerceSearchPosCatalog", {
    token: staff,
    input: { query: "pos-test", limit: 1 },
  });
  expect(await limited.json()).toMatchObject({ result: { hasMore: true } });
});
