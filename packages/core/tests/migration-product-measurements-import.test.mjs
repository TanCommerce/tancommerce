import { commitDocument, getStorage } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { planWooProductCsv } from "../../../scripts/woocommerce-parity/migration-product-csv.mjs";
import { reconcileProductCsv } from "../../../scripts/woocommerce-parity/reconcile-product-csv.mjs";
import { op, staff, viewer } from "./checkout-fixture.ts";

it("imports and exports converted measurements through authorized CMS operations", async () => {
  await commitDocument("store_settings", "weight-unit", {
    key: "weight_unit",
    valueJson: "kg",
    published: false,
  });
  await commitDocument("store_settings", "dimension-unit", {
    key: "dimension_unit",
    valueJson: "cm",
    published: false,
  });
  await commitDocument("shipping_class", "parcel", {
    name: "Parcel class",
    slug: "parcel",
    published: true,
  });
  const plan = planWooProductCsv(
    {
      woocommerceVersion: "11.4.1",
      currencyDecimals: { USD: 2 },
      weightUnit: "lbs",
      dimensionUnit: "in",
      shippingClassMappings: [{ sourceId: 8, sourceSlug: "bulky", targetName: "Parcel class" }],
      categoryMappings: [
        { sourceId: 17, sourceName: "Boxes", sourceSlug: "boxes", path: ["Boxes"] },
      ],
      tagMappings: [{ sourceId: 21, sourceName: "Gift", sourceSlug: "gift", targetName: "Gift" }],
      products: [
        {
          id: 1,
          type: "simple",
          sku: "MEASURE",
          name: "Parcel",
          slug: "parcel",
          status: "publish",
          regular_price: "10.00",
          sale_price: "",
          description: "Parcel",
          catalog_visibility: "visible",
          tax_status: "taxable",
          tax_class: "",
          virtual: false,
          manage_stock: false,
          stock_status: "instock",
          backorders: "no",
          sold_individually: false,
          reviews_allowed: true,
          menu_order: 0,
          weight: "2.5",
          shipping_class_id: 8,
          shipping_class: "bulky",
          categories: [{ id: 17, name: "Boxes", slug: "boxes" }],
          tags: [{ id: 21, name: "Gift", slug: "gift" }],
          dimensions: { length: "12", width: "8.25", height: "0" },
        },
      ],
    },
    { currency: "USD", priceBasis: "exclusive" },
  );
  expect(plan.diagnostics).toEqual([]);
  const input = { csv: plan.csv };
  const denied = await op("tancommerceImportProductsCsv", { token: viewer, method: "POST", input });
  expect(denied.status).not.toBe(200);
  const imported = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input,
  });
  expect(await imported.json()).toMatchObject({ result: { status: "imported", imported: 1 } });
  const storage = await getStorage();
  const products = await storage.queryDocuments({ collections: ["product"], publishedOnly: false });
  expect(products.items.find((row) => row.doc.title === "Parcel")?.doc).toMatchObject({
    weight: "1.133981",
    length: "30.48",
    width: "20.955",
    height: "0",
  });
  const exported = await op("tancommerceExportProductsCsv", {
    token: staff,
    input: { skus: ["MEASURE"] },
  });
  expect(exported.status).toBe(200);
  expect(reconcileProductCsv(plan.csv, await exported.json()).reconciled).toBe(true);
});
