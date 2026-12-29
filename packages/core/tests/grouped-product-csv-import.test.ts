import { getStorage } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { parseProductCsvImport } from "../src/product-csv-import.ts";
import { op, staff } from "./checkout-fixture.ts";

const header = "Type,SKU,Name,Published,Regular price,TanCommerce currency,Grouped products";
it("imports ordered grouped children including forward references and exports stable SKUs", async () => {
  const csv =
    header +
    '\ngrouped,GROUP-1,Gift set,1,,,"ITEM-B, ITEM-A"\nsimple,ITEM-A,First,1,10,USD,\nsimple,ITEM-B,Second,1,20,USD,';
  const response = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input: { csv },
  });
  expect(response.status, await response.clone().text()).toBe(200);
  expect(await response.json()).toMatchObject({ result: { status: "imported", imported: 3 } });
  const storage = await getStorage();
  const products = await storage.queryDocuments({ collections: ["product"], publishedOnly: false });
  const group = products.items.find((p) => p.doc.sku === "GROUP-1");
  const first = products.items.find((p) => p.doc.title === "First");
  const second = products.items.find((p) => p.doc.title === "Second");
  expect(group?.doc).toMatchObject({
    productType: "grouped",
    groupedProducts: [second?.id, first?.id],
  });
  const exported = await op("tancommerceExportProductsCsv", {
    token: staff,
    input: { skus: ["GROUP-1"] },
  });
  expect(exported.status).toBe(200);
  const result = await exported.json();
  expect(JSON.stringify(result)).toContain("ITEM-B, ITEM-A");
});

it("rejects missing, duplicate, recursive and non-simple grouped children atomically", async () => {
  for (const children of ["MISSING", "GROUP-1", "GROUP-2", "ITEM-A, ITEM-A"]) {
    const csv =
      header +
      `\ngrouped,GROUP-1,Group,1,,,"${children}"\ngrouped,GROUP-2,Other group,1,,,\nsimple,ITEM-A,Item,1,10,USD,`;
    const response = await op("tancommerceImportProductsCsv", {
      token: staff,
      method: "POST",
      input: { csv },
    });
    expect(await response.json()).toMatchObject({ result: { status: "invalid", imported: 0 } });
  }
  expect(
    parseProductCsvImport(header + "\ngrouped,GROUP-X,Bad,1,10,USD,").errors.length,
  ).toBeGreaterThan(0);
});
