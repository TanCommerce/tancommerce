import { commitDocument, getStorage } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { parseVariationUpdateCsv } from "../src/variation-csv-update-ops.ts";
import { op, staff, viewer } from "./checkout-fixture.ts";

const call = (csv: string, applyToken?: string, token = staff) =>
  op("tancommerceUpdateVariationCsv", { token, method: "POST", input: { csv, applyToken } });

async function previewToken(csv: string) {
  const response = await call(csv);
  expect(response.status, await response.clone().text()).toBe(200);
  return z.object({ result: z.object({ token: z.string() }) }).parse(await response.json()).result
    .token;
}

const parent = { title: "Shirt", productType: "variable", sku: "SHIRT", published: true };
const red = {
  product: "shirt",
  sku: "RED",
  currency: "USD",
  priceCents: 1000,
  salePriceEnabled: false,
  salePriceCents: "",
  inventory: 5,
  trackInventory: true,
  stockSource: "variant",
  backorders: "no",
  isActive: true,
  published: true,
};

it("previews and atomically updates matched variation prices and stock", async () => {
  await commitDocument("product", "shirt", parent);
  await commitDocument("product_variant", "red", red);
  await commitDocument("product_variant", "blue", { ...red, sku: "BLUE" });
  const csv =
    "Type,SKU,Parent,Regular price,Sale price,Stock\nvariation,RED,SHIRT,12.50,9.25,8\nvariation,BLUE,SHIRT,11.00,,3\n";
  expect((await call(csv, undefined, viewer)).status).toBe(403);
  const token = await previewToken(csv);
  await commitDocument("product", "shirt", { ...parent, title: "New title" });
  expect((await call(csv, token)).status).toBe(409);
  const fresh = await previewToken(csv);
  const applied = await call(csv, fresh);
  expect(applied.status, await applied.clone().text()).toBe(200);
  expect(await applied.json()).toMatchObject({ result: { status: "updated", changed: 2 } });
  const storage = await getStorage();
  expect((await storage.getDocument("product_variant", "red"))?.doc).toMatchObject({
    priceCents: 1250,
    salePriceEnabled: true,
    salePriceCents: "925",
    inventory: 8,
  });
  expect((await storage.getDocument("product_variant", "blue"))?.doc).toMatchObject({
    priceCents: 1100,
    salePriceEnabled: false,
    inventory: 3,
  });
  const again = await call(csv, await previewToken(csv));
  expect(await again.json()).toMatchObject({ result: { changed: 0, unchanged: 2 } });
});

it("rejects unsafe matches and invalid later rows before any write", async () => {
  await commitDocument("product", "shirt", parent);
  await commitDocument("product_variant", "red", red);
  await commitDocument("product_variant", "blue", { ...red, sku: "BLUE", stockSource: "product" });
  const csv = "SKU,Parent,Stock\nRED,SHIRT,9\nBLUE,SHIRT,2\n";
  expect((await call(csv)).status).toBe(409);
  const storage = await getStorage();
  expect((await storage.getDocument("product_variant", "red"))?.doc.inventory).toBe(5);
  expect((await call("SKU,Parent,Regular price\nRED,WRONG,1\n")).status).toBe(409);
  expect((await call("SKU,Parent,Regular price,Sale price\nRED,SHIRT,1,2\n")).status).toBe(400);
  await commitDocument("product_variant", "red", { ...red, saleStartsOn: "2026-01-01" });
  expect((await call("SKU,Parent,Sale price\nRED,SHIRT,2\n")).status).toBe(409);
  await commitDocument("product_variant", "red", { ...red, currency: "JPY" });
  expect((await call("SKU,Parent,Regular price\nRED,SHIRT,1.25\n")).status).toBe(400);
  await commitDocument("product", "duplicate", { ...parent, sku: "red", published: false });
  expect((await call("SKU,Parent,Regular price\nRED,SHIRT,2\n")).status).toBe(409);
});

it("rejects malformed or unsupported CSV columns and unsafe identifiers", () => {
  for (const csv of [
    "SKU,Parent,Stock\na,b,1\nA,b,2\n",
    "SKU,Parent,Stock\na,id:123,1\n",
    "SKU,Parent,Stock\n=1,b,1\n",
    "SKU,Parent,Stock,Name\na,b,1,changed\n",
    "SKU,Parent,Stock,Stock\na,b,1,2\n",
    "Type,SKU,Parent,Stock\nsimple,a,b,1\n",
    'SKU,Parent,Stock\na,b,"1',
  ]) {
    expect(() => parseVariationUpdateCsv(csv)).toThrow();
  }
});
