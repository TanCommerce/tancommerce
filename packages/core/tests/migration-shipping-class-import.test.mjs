import { commitDocument, getStorage } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { planWooProductCsv } from "../../../scripts/woocommerce-parity/migration-product-csv.mjs";
import { reconcileProductCsv } from "../../../scripts/woocommerce-parity/reconcile-product-csv.mjs";
import { op, staff, viewer } from "./checkout-fixture.ts";

it("imports a reviewed shipping class and reconciles its exported name", async () => {
  await commitDocument("shipping_class", "large", {
    name: "Large parcel",
    slug: "large",
    published: true,
  });
  const snapshot = {
    woocommerceVersion: "11.4.1",
    currencyDecimals: { USD: 2 },
    shippingClassMappings: [{ sourceId: 8, sourceSlug: "bulky", targetName: "Large parcel" }],
    categoryMappings: [
      { sourceId: 17, sourceName: "Boxes", sourceSlug: "boxes", path: ["Home", "Boxes"] },
    ],
    tagMappings: [{ sourceId: 21, sourceName: "Gift", sourceSlug: "gift", targetName: "Gift" }],
    products: [
      {
        id: 1,
        type: "simple",
        sku: "BOX",
        name: "Box",
        slug: "box",
        status: "publish",
        regular_price: "12.00",
        sale_price: "",
        virtual: false,
        catalog_visibility: "visible",
        description: "Box",
        tax_status: "taxable",
        tax_class: "",
        manage_stock: true,
        stock_quantity: 3,
        stock_status: "instock",
        backorders: "no",
        low_stock_amount: null,
        sold_individually: false,
        reviews_allowed: true,
        menu_order: 0,
        shipping_class_id: 8,
        shipping_class: "bulky",
        categories: [{ id: 17, name: "Boxes", slug: "boxes" }],
        tags: [{ id: 21, name: "Gift", slug: "gift" }],
      },
    ],
  };
  const plan = planWooProductCsv(snapshot, { currency: "USD", priceBasis: "exclusive" });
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
  expect(products.items.find((row) => row.doc.title === "Box")?.doc.shippingClass).toBe("large");
  const exported = await op("tancommerceExportProductsCsv", {
    token: staff,
    input: { skus: ["BOX"] },
  });
  expect(exported.status, await exported.clone().text()).toBe(200);
  expect(reconcileProductCsv(plan.csv, await exported.json()).reconciled).toBe(true);
  snapshot.products[0].shipping_class = "changed";
  expect(planWooProductCsv(snapshot, { currency: "USD", priceBasis: "exclusive" }).csv).toBeNull();
});

it("rejects missing, draft and ambiguous shipping classes without writing", async () => {
  await commitDocument("shipping_class", "draft", {
    name: "Draft",
    slug: "draft",
    published: false,
  });
  await commitDocument("shipping_class", "a", { name: "Duplicate", slug: "a", published: true });
  await commitDocument("shipping_class", "b", { name: "Duplicate", slug: "b", published: true });
  for (const name of ["Missing", "Draft", "Duplicate"]) {
    const csv =
      "Type,SKU,Name,Published,Regular price,TanCommerce currency,Shipping class\nsimple,NO-BOX,No box,1,10.00,USD," +
      name;
    for (const operation of [
      "tancommercePreviewProductsCsvImport",
      "tancommerceImportProductsCsv",
    ]) {
      const response = await op(operation, { token: staff, method: "POST", input: { csv } });
      expect(await response.json()).toMatchObject({
        result: { status: "invalid", errors: [{ field: "Shipping class" }] },
      });
    }
  }
});
