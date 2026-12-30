import { commitDocument } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { planWooProductCsv } from "../../../scripts/woocommerce-parity/migration-product-csv.mjs";
import { reconcileProductCsv } from "../../../scripts/woocommerce-parity/reconcile-product-csv.mjs";
import { op, staff, viewer } from "./checkout-fixture.ts";

it("requires the target store time zone and reconciles authorized sale dates", async () => {
  const plan = planWooProductCsv(
    {
      woocommerceVersion: "11.4.1",
      currencyDecimals: { USD: 2 },
      storeTimeZone: "America/New_York",
      products: [
        {
          id: 1,
          type: "simple",
          sku: "SALE",
          name: "Sale",
          slug: "sale",
          status: "publish",
          regular_price: "10.00",
          sale_price: "8.00",
          description: "Sale",
          virtual: false,
          catalog_visibility: "visible",
          tax_status: "taxable",
          tax_class: "",
          manage_stock: false,
          stock_status: "instock",
          backorders: "no",
          sold_individually: false,
          reviews_allowed: true,
          menu_order: 0,
          date_on_sale_from: "2026-03-08T00:00:00",
          date_on_sale_to: "2026-03-08T23:59:59",
        },
      ],
    },
    { currency: "USD", priceBasis: "exclusive" },
  );
  expect(plan.diagnostics).toEqual([]);
  const input = { csv: plan.csv };
  const invalid = await op("tancommercePreviewProductsCsvImport", {
    token: staff,
    method: "POST",
    input,
  });
  expect(await invalid.json()).toMatchObject({
    result: { status: "invalid", errors: [{ field: "TanCommerce sale time zone" }] },
  });
  await commitDocument("store_settings", "time-zone", {
    key: "time_zone",
    valueJson: "America/New_York",
    published: false,
  });
  const denied = await op("tancommerceImportProductsCsv", { token: viewer, method: "POST", input });
  expect(denied.status).not.toBe(200);
  const imported = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input,
  });
  expect(await imported.json()).toMatchObject({ result: { status: "imported", imported: 1 } });
  const exported = await op("tancommerceExportProductsCsv", {
    token: staff,
    input: { skus: ["SALE"] },
  });
  expect(exported.status).toBe(200);
  expect(reconcileProductCsv(plan.csv, await exported.json()).reconciled).toBe(true);
});
