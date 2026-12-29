import { getStorage } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { parseProductCsvImport } from "../src/product-csv-import.ts";
import { op, staff, viewer } from "./checkout-fixture.ts";

const headers =
  "Type,SKU,Name,Published,Regular price,TanCommerce currency,Commodity code (HS code),Country of origin,Customs description";

it("imports and exports validated customs values and preserves omitted fields", async () => {
  const csv = headers + "\nsimple,CUSTOMS-1,Tea,1,10,USD,0012.34-56,ng,Green tea";
  expect(parseProductCsvImport(csv).rows[0]).toMatchObject({
    customsCommodityCode: "00123456",
    customsCountryOfOrigin: "NG",
    customsDescription: "Green tea",
  });
  const response = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input: { csv },
  });
  expect(response.status, await response.clone().text()).toBe(200);
  const storage = await getStorage();
  const products = () => storage.queryDocuments({ collections: ["product"], publishedOnly: false });
  const product = (await products()).items.find(
    (item) => item.doc.sku === "CUSTOMS-1" || item.doc.title === "Tea",
  );
  expect(product?.doc).toMatchObject({
    customsCommodityCode: "00123456",
    customsCountryOfOrigin: "NG",
    customsDescription: "Green tea",
  });
  const update = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input: {
      csv: "Type,SKU,Name,Published,Regular price,TanCommerce currency\nsimple,CUSTOMS-1,Tea updated,1,10,USD",
      updateExisting: true,
    },
  });
  expect(update.status).toBe(200);
  expect(
    (await products()).items.find((item) => item.id === product?.id)?.doc.customsCountryOfOrigin,
  ).toBe("NG");
  const exported = await op("tancommerceExportProductsCsv", { token: staff });
  expect(exported.status).toBe(200);
  expect(await exported.text()).toContain("00123456");
  const denied = await op("tancommerceExportProductsCsv", { token: viewer });
  expect(denied.status).not.toBe(200);
});

it("rejects invalid customs data before any write", async () => {
  const csv = headers + "\nsimple,CUSTOMS-BAD,Invalid,1,10,USD,123,ZZ,<shirt>";
  expect(parseProductCsvImport(csv).errors.map((error) => error.field)).toEqual([
    "Commodity code (HS code)",
    "Country of origin",
    "Customs description",
  ]);
  const response = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input: { csv },
  });
  expect(await response.json()).toMatchObject({ result: { status: "invalid" } });
});
