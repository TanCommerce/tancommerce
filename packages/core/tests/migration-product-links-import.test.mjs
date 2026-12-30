import { commitDocument } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { planWooProductCsv } from "../../../scripts/woocommerce-parity/migration-product-csv.mjs";
import { reconcileProductCsv } from "../../../scripts/woocommerce-parity/reconcile-product-csv.mjs";
import { op, staff } from "./checkout-fixture.ts";

it("imports linked products atomically and reconciles the staff export", async () => {
  const base = {
    type: "simple",
    status: "publish",
    regular_price: "10.00",
    sale_price: "",
    description: "Item",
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
    upsell_ids: [],
    cross_sell_ids: [],
  };
  await commitDocument("store_settings", "time-zone", {
    key: "time_zone",
    valueJson: "UTC",
    published: false,
  });
  const plan = planWooProductCsv(
    {
      woocommerceVersion: "11.4.1",
      currencyDecimals: { USD: 2 },
      storeTimeZone: "UTC",
      products: [
        {
          ...base,
          id: 1,
          sku: "MUG",
          name: "Mug",
          slug: "migration-linked-mug",
          upsell_ids: [2],
          cross_sell_ids: [3],
          date_on_sale_from: "2026-03-08T00:00:00",
          date_on_sale_to: null,
          sale_price: "8.00",
        },
        {
          ...base,
          id: 2,
          sku: "LARGE",
          name: "Large",
          slug: "migration-linked-large",
          date_on_sale_from: null,
          date_on_sale_to: null,
        },
        {
          ...base,
          id: 3,
          sku: "SPOON",
          name: "Spoon",
          slug: "migration-linked-spoon",
          date_on_sale_from: null,
          date_on_sale_to: null,
        },
      ],
    },
    { currency: "USD", priceBasis: "exclusive" },
  );
  expect(plan.diagnostics).toEqual([]);
  const imported = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input: { csv: plan.csv },
  });
  const result = await imported.json();
  expect(result, JSON.stringify(result)).toMatchObject({
    result: { status: "imported", imported: 3 },
  });
  const exported = await op("tancommerceExportProductsCsv", {
    token: staff,
    input: { skus: ["MUG", "LARGE", "SPOON"] },
  });
  expect(exported.status).toBe(200);
  expect(reconcileProductCsv(plan.csv, await exported.json()).reconciled).toBe(true);
});
