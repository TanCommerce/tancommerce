import { getStorage } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { op, staff } from "./checkout-fixture.ts";

const header =
  'Type,SKU,Name,Published,Regular price,TanCommerce currency,"GTIN, UPC, EAN, or ISBN"\n';

async function importCsv(csv: string, updateExisting = false) {
  const response = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input: { csv, updateExisting },
  });
  expect(response.status, await response.clone().text()).toBe(200);
  return z
    .object({ result: z.object({ status: z.string(), errors: z.array(z.unknown()) }) })
    .parse(await response.json()).result;
}
async function gtin() {
  const storage = await getStorage();
  const variants = await storage.queryDocuments({
    collections: ["product_variant"],
    publishedOnly: false,
  });
  return variants.items.find((item) => item.doc.sku === "GTIN-ITEM")?.doc.gtin;
}

it("imports, exports, preserves and clears numeric GTIN text on a simple product", async () => {
  expect(
    await importCsv(header + "simple,GTIN-ITEM,GTIN item,1,10,USD,00012345678905"),
  ).toMatchObject({ status: "imported", errors: [] });
  expect(await gtin()).toBe("00012345678905");
  const exported = await op("tancommerceExportProductsCsv", {
    token: staff,
    input: { skus: ["GTIN-ITEM"] },
  });
  const csv = z.object({ result: z.object({ csv: z.string() }) }).parse(await exported.json())
    .result.csv;
  expect(csv).toContain("00012345678905");
  expect(
    await importCsv(
      "Type,SKU,Name,Published,Regular price,TanCommerce currency\nsimple,GTIN-ITEM,GTIN item,1,10,USD",
      true,
    ),
  ).toMatchObject({ status: "imported" });
  expect(await gtin()).toBe("00012345678905");
  expect(await importCsv(header + "simple,GTIN-ITEM,GTIN item,1,10,USD,", true)).toMatchObject({
    status: "imported",
  });
  expect(await gtin()).toBe("");
  expect(
    await importCsv(header + "simple,GTIN-ITEM,GTIN item,1,10,USD,ABC123", true),
  ).toMatchObject({
    status: "invalid",
    errors: [expect.objectContaining({ field: "GTIN, UPC, EAN, or ISBN" })],
  });
  expect(await gtin()).toBe("");
}, 30_000);
