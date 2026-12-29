import { commitDocument, getStorage } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { parseMpnCsv } from "../src/product-mpn-csv-ops.ts";
import { op, staff, viewer } from "./checkout-fixture.ts";

const call = (input: { csv: string; applyToken?: string }, token = staff) =>
  op("tancommerceUpdateProductMpnCsv", { token, method: "POST", input });

it("updates unique published product and variation MPNs without changing other fields", async () => {
  const product = {
    title: "Shirt",
    productType: "variable",
    sku: "SHIRT",
    mpn: "old",
    published: true,
  };
  const variant = {
    product: "shirt",
    sku: "SHIRT-RED",
    mpn: "old-variant",
    currency: "USD",
    priceCents: 1000,
    published: true,
  };
  await commitDocument("product", "shirt", product);
  await commitDocument("product_variant", "red", variant);
  const csv =
    "Type,SKU,MPN,Name\nvariable,SHIRT,000123,Ignored\nvariation,SHIRT-RED,0000123400,Ignored\n";
  expect((await call({ csv }, viewer)).status).toBe(403);
  const preview = await call({ csv });
  expect(preview.status, await preview.clone().text()).toBe(200);
  const result = z
    .object({
      result: z.object({
        token: z.string(),
        changed: z.int(),
        ignoredColumns: z.array(z.string()),
      }),
    })
    .parse(await preview.json()).result;
  expect(result).toMatchObject({ changed: 2, ignoredColumns: ["Type", "Name"] });
  await commitDocument("product", "shirt", { ...product, title: "Changed shirt" });
  expect((await call({ csv, applyToken: result.token })).status).toBe(409);
  const fresh = z
    .object({ result: z.object({ token: z.string() }) })
    .parse(await (await call({ csv })).json()).result;
  const applied = await call({ csv, applyToken: fresh.token });
  expect(applied.status, await applied.clone().text()).toBe(200);
  expect(await applied.json()).toMatchObject({ result: { status: "updated", changed: 2 } });
  const storage = await getStorage();
  expect((await storage.getDocument("product", "shirt"))?.doc).toMatchObject({
    title: "Changed shirt",
    mpn: "000123",
  });
  expect((await storage.getDocument("product_variant", "red"))?.doc).toMatchObject({
    priceCents: 1000,
    mpn: "0000123400",
  });
  const clear = "SKU,MPN\nSHIRT-RED,\n";
  const clearPreview = z
    .object({ result: z.object({ token: z.string() }) })
    .parse(await (await call({ csv: clear })).json()).result;
  expect((await call({ csv: clear, applyToken: clearPreview.token })).status).toBe(200);
  expect((await storage.getDocument("product_variant", "red"))?.doc.mpn).toBe("");
  expect((await call({ csv: "SKU,MPN\nMISSING,123\n" })).status).toBe(409);
  await commitDocument("product", "duplicate", {
    title: "Duplicate",
    productType: "variable",
    sku: "shirt-red",
    published: false,
  });
  expect((await call({ csv: clear })).status).toBe(409);
});

it("rejects malformed, duplicate, formula-bearing and oversized MPN CSV input", () => {
  for (const csv of [
    "SKU,MPN\na,=1+1\n",
    "SKU,MPN\na,1\nA,2\n",
    "SKU,MPN\na,1,extra\n",
    "SKU,SKU,MPN\na,a,1\n",
    'SKU,MPN\na,"unterminated',
    "SKU,MPN\n" + "a".repeat(1_048_576),
  ]) {
    expect(() => parseMpnCsv(csv)).toThrow();
  }
});
