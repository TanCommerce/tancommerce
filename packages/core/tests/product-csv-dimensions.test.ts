import { commitDocument, getStorage } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { parseProductCsvImport } from "../src/product-csv-import.ts";
import { productCsvHeaders } from "../src/product-csv.ts";
import { context, op, staff, viewer } from "./checkout-fixture.ts";

it("converts recognized dimension columns and rejects ambiguous or invalid values", () => {
  const header = "Type,SKU,Name,Published,Regular price,TanCommerce currency";
  const parsed = parseProductCsvImport(
    header + ",Length (cm),Width (mm),Height (in)\nsimple,DIM-1,Box,1,10.00,USD,25.4,25.4,2.5",
    undefined,
    undefined,
    [],
    "in",
  );
  expect(parsed.errors).toEqual([]);
  expect(parsed.rows[0]?.dimensions).toEqual({ length: "10", width: "1", height: "2.5" });
  expect(productCsvHeaders("kg", [], "yd")).toContain("Length (yd)");
  for (const suffix of [
    ",Length (cm),Length (in)\nsimple,DIM-1,Box,1,10.00,USD,1,2",
    ",Width (cm)\nsimple,DIM-1,Box,1,10.00,USD,-1",
    ",Height (ft)\nsimple,DIM-1,Box,1,10.00,USD,2",
    ",Length (cm)\nsimple,DIM-1,Box,1,10.00,USD,=1+2",
  ]) {
    expect(parseProductCsvImport(header + suffix).errors.length).toBeGreaterThan(0);
  }
});

it("imports and exports dimensions using the private store unit and preserves omitted fields", async () => {
  const setting = await op("tancommerceSaveDimensionUnitSettings", {
    token: staff,
    method: "POST",
    input: { unit: "in", expectedVersion: "0" },
  });
  expect(setting.status, await setting.clone().text()).toBe(200);
  const csv =
    "Type,SKU,Name,Published,Regular price,TanCommerce currency,Length (cm),Width (mm),Height (in)\n" +
    "simple,DIM-CSV,Dimension box,1,10.00,USD,25.4,25.4,2.5";
  const preview = await op("tancommercePreviewProductsCsvImport", {
    token: staff,
    method: "POST",
    input: { csv },
  });
  expect(await preview.json()).toMatchObject({ result: { status: "ready", errors: [] } });
  const imported = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input: { csv },
  });
  expect(await imported.json()).toMatchObject({ result: { status: "imported", imported: 1 } });
  const initialStorage = await getStorage();
  const initialVariant = (
    await initialStorage.queryDocuments({ collections: ["product_variant"], publishedOnly: false })
  ).items.find((row) => row.doc.sku === "DIM-CSV");
  expect(initialVariant).toBeDefined();
  if (!initialVariant) {
    throw new Error("Missing imported variant.");
  }
  await commitDocument(
    "product_variant",
    initialVariant.id,
    { ...initialVariant.doc, length: "99" },
    {
      ctx: context,
      expectedRevision: z.int().positive().parse(initialVariant.doc._revision),
    },
  );
  const updated = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input: {
      csv: "Type,SKU,Name,Published,Regular price,TanCommerce currency,Length (cm)\nsimple,DIM-CSV,Dimension box,1,10.00,USD,",
      updateExisting: true,
    },
  });
  expect(await updated.json()).toMatchObject({ result: { status: "imported", updated: 1 } });
  const storage = await getStorage();
  const product = (
    await storage.queryDocuments({ collections: ["product"], publishedOnly: false })
  ).items.find((row) => row.doc.title === "Dimension box");
  expect(product?.doc).toMatchObject({ length: "", width: "1", height: "2.5" });
  const variant = (
    await storage.queryDocuments({ collections: ["product_variant"], publishedOnly: false })
  ).items.find((row) => row.doc.sku === "DIM-CSV");
  expect(variant?.doc.length).toBe("");
  const exported = await op("tancommerceExportProductsCsv", {
    token: staff,
    input: { skus: ["DIM-CSV"] },
  });
  expect(exported.status, await exported.clone().text()).toBe(200);
  const result = z.object({ result: z.object({ csv: z.string() }) }).parse(await exported.json());
  expect(result.result.csv).toContain("Length (in),Width (in),Height (in)");
  expect(result.result.csv).toContain(",1,2.5,");
  const denied = await op("tancommerceImportProductsCsv", {
    token: viewer,
    method: "POST",
    input: { csv },
  });
  expect(denied.status).not.toBe(200);
});
