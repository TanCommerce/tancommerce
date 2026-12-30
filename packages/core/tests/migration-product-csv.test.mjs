import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { it } from "vite-plus/test";
import { fileURLToPath } from "node:url";
import { parseProductCsvImport } from "../src/product-csv-import.ts";
import { planWooProductCsv } from "../../../scripts/woocommerce-parity/migration-product-csv.mjs";

const cli = fileURLToPath(
  new URL("../../../scripts/woocommerce-parity/migration-product-csv.mjs", import.meta.url),
);

function snapshot() {
  return {
    woocommerceVersion: "11.4.1",
    currencyDecimals: { USD: 2, JPY: 0 },
    products: [
      {
        id: 1,
        type: "simple",
        sku: "MUG-1",
        name: "Coffee Mug",
        slug: "coffee-mug",
        status: "publish",
        regular_price: "12.34",
        sale_price: "9.50",
        mpn: "MPN-1",
        virtual: false,
        catalog_visibility: "visible",
        description: 'A "large" mug.\nHand wash.',
        tax_status: "taxable",
        tax_class: "",
        manage_stock: true,
        stock_quantity: 3,
        stock_status: "instock",
        backorders: "notify",
        low_stock_amount: 2,
        sold_individually: false,
        reviews_allowed: true,
        menu_order: 4,
        downloadable: false,
        download_limit: -1,
        download_expiry: -1,
        featured: false,
        parent_id: 0,
        shipping_class_id: 0,
        categories: [],
        meta_data: [],
        dimensions: { length: "", width: "", height: "" },
        permalink: "https://example.test/mug",
      },
    ],
  };
}

const options = { currency: "USD", priceBasis: "exclusive" };

it("produces CSV accepted by the actual TanCommerce product importer", () => {
  const report = planWooProductCsv(snapshot(), options);
  assert.deepEqual(report.diagnostics, []);
  assert.equal(report.planned, 1);
  const parsed = parseProductCsvImport(report.csv, undefined, "kg");
  assert.deepEqual(parsed.errors, []);
  const [row] = parsed.rows;
  assert.equal(row.sku, "MUG-1");
  assert.equal(row.name, "Coffee Mug");
  assert.equal(row.currency, "USD");
  assert.equal(row.regularPriceCents, 1234);
  assert.equal(row.salePriceCents, "950");
  assert.equal(row.inventory, 3);
  assert.equal(row.backorders, "notify");
  assert.equal(row.lowStockAmount, 2);
  assert.equal(row.description, 'A "large" mug.\nHand wash.');
  assert.equal(row.published, true);
});

it("supports draft virtual products without stock tracking", () => {
  const input = snapshot();
  Object.assign(input.products[0], {
    status: "draft",
    virtual: true,
    manage_stock: false,
    stock_quantity: null,
    stock_status: "outofstock",
    sale_price: "",
    low_stock_amount: null,
  });
  const parsed = parseProductCsvImport(planWooProductCsv(input, options).csv, undefined, "kg");
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.rows[0].virtual, true);
  assert.equal(parsed.rows[0].published, false);
  assert.equal(parsed.rows[0].trackInventory, false);
  assert.equal(parsed.rows[0].stockStatus, "out_of_stock");
});

it("blocks partial export when a product has unmapped data or unsafe content", () => {
  const input = snapshot();
  input.products[0].images = [];
  input.products.push({
    ...input.products[0],
    id: 2,
    sku: "BAD",
    name: "=SUM(A1)",
    slug: "sum-a1",
    meta_data: [{ key: "private", value: "secret" }],
    images: [{ id: 17 }],
  });
  const report = planWooProductCsv(input, options);
  assert.equal(report.csv, null);
  assert.equal(report.planned, 1);
  assert.ok(report.diagnostics[0].errors.includes("spreadsheet_formula"));
  assert.ok(report.diagnostics[0].errors.includes("unsupported_field:meta_data"));
  assert.ok(report.diagnostics[0].errors.includes("invalid_or_unmapped_product_media"));
  assert.doesNotMatch(JSON.stringify(report), /secret|private/);
});

it("rejects duplicate identities, custom slugs, unrepresentable stock and sale schedules", () => {
  const input = snapshot();
  input.products.push({
    ...input.products[0],
    id: 2,
    slug: "Custom Slug",
    stock_status: "onbackorder",
    date_on_sale_from: "2026-12-24T12:00:00",
  });
  const report = planWooProductCsv(input, options);
  assert.equal(report.csv, null);
  assert.ok(report.diagnostics[0].errors.includes("missing_or_duplicate_sku"));
  assert.ok(report.diagnostics[1].errors.includes("invalid_or_duplicate_slug"));
  assert.ok(report.diagnostics[1].errors.includes("unsupported_stock"));
  assert.ok(report.diagnostics[1].errors.includes("unsupported_field:date_on_sale_from"));
});

it("requires explicit supported currency, precision, price basis and version", () => {
  const input = snapshot();
  assert.throws(() => planWooProductCsv(input, { currency: "JPY", priceBasis: "exclusive" }));
  assert.throws(() => planWooProductCsv(input, { currency: "USD" }));
  input.woocommerceVersion = "11.3.2";
  assert.throws(() => planWooProductCsv(input, options));
});

it("CLI emits CSV only for a fully supported snapshot and hides malformed input", () => {
  const input = snapshot();
  const args = [cli, "--currency", "USD", "--prices-exclude-tax", "--csv"];
  const valid = spawnSync(process.execPath, args, {
    input: JSON.stringify(input),
    encoding: "utf8",
  });
  assert.equal(valid.status, 0);
  assert.deepEqual(parseProductCsvImport(valid.stdout, undefined, "kg").errors, []);
  input.products[0].type = "variable";
  const blocked = spawnSync(process.execPath, args, {
    input: JSON.stringify(input),
    encoding: "utf8",
  });
  assert.equal(blocked.status, 1);
  assert.equal(JSON.parse(blocked.stdout).canExport, false);
  const malformed = spawnSync(process.execPath, args, {
    input: "private malformed",
    encoding: "utf8",
  });
  assert.equal(malformed.status, 2);
  assert.doesNotMatch(malformed.stderr, /private malformed/);
});

it("preserves literal Woo description escapes through REST migration", () => {
  const input = snapshot();
  input.products[0].description = "First\nliteral \\n";
  const report = planWooProductCsv(input, options);
  assert.deepEqual(report.diagnostics, []);
  const parsed = parseProductCsvImport(report.csv, undefined, "kg");
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.rows[0].description, input.products[0].description);
});

it("maps featured products and short descriptions from Woo REST snapshots", () => {
  const input = snapshot();
  Object.assign(input.products[0], { featured: true, short_description: "Brief\nSecond" });
  const report = planWooProductCsv(input, options);
  assert.deepEqual(report.diagnostics, []);
  const parsed = parseProductCsvImport(report.csv, undefined, "kg");
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.rows[0].featured, true);
  assert.equal(parsed.rows[0].shortDescription, "Brief\nSecond");
  input.products[0].featured = "yes";
  const invalid = planWooProductCsv(input, options);
  assert.equal(invalid.planned, 0);
  assert.ok(invalid.diagnostics.length);
});

it("maps customs fields from Woo snapshots and rejects invalid values", () => {
  const input = snapshot();
  Object.assign(input.products[0], {
    customs_commodity_code: "0012.34",
    customs_country_of_origin: "ng",
    customs_description: "Ceramic mug",
  });
  const report = planWooProductCsv(input, options);
  assert.deepEqual(report.diagnostics, []);
  const [row] = parseProductCsvImport(report.csv, undefined, "kg").rows;
  assert.equal(row.customsCommodityCode, "001234");
  assert.equal(row.customsCountryOfOrigin, "NG");
  assert.equal(row.customsDescription, "Ceramic mug");
  input.products[0].customs_description = "<invalid>";
  const invalid = planWooProductCsv(input, options);
  assert.equal(invalid.planned, 0);
  assert.ok(invalid.diagnostics.length);
});

it("maps purchase notes from Woo REST and rejects oversized notes", () => {
  const input = snapshot();
  input.products[0].purchase_note = "Read first\nThen use";
  const report = planWooProductCsv(input, options);
  assert.deepEqual(report.diagnostics, []);
  const parsed = parseProductCsvImport(report.csv, undefined, "kg");
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.rows[0].purchaseNote, "Read first\nThen use");
  input.products[0].purchase_note = "x".repeat(2001);
  assert.equal(planWooProductCsv(input, options).csv, null);
});

it("maps external and grouped products using stable source SKUs", () => {
  const input = snapshot();
  const base = input.products[0];
  const nonVariant = {
    ...base,
    manage_stock: false,
    stock_quantity: null,
    backorders: "no",
    low_stock_amount: null,
  };
  input.products.push(
    {
      ...nonVariant,
      id: 2,
      sku: "EXT-1",
      name: "External",
      slug: "external",
      type: "external",
      external_url: "https://merchant.example/item",
      button_text: "Visit",
      regular_price: "",
      sale_price: "",
    },
    {
      ...nonVariant,
      id: 3,
      sku: "GROUP-1",
      name: "Group",
      slug: "group",
      type: "grouped",
      grouped_products: [1],
      regular_price: "",
      sale_price: "",
    },
  );
  const plan = planWooProductCsv(input, options);
  assert.deepEqual(plan.diagnostics, []);
  const rows = parseProductCsvImport(plan.csv, undefined, "kg").rows;
  assert.equal(rows[1].productType, "external");
  assert.equal(rows[1].externalUrl, "https://merchant.example/item");
  assert.equal(rows[1].externalPriceEnabled, false);
  assert.equal(rows[2].productType, "grouped");
  assert.deepEqual(rows[2].groupedProducts, ["MUG-1"]);
  input.products[2].grouped_products = [999];
  const invalid = planWooProductCsv(input, options);
  assert.equal(invalid.csv, null);
  assert.ok(invalid.diagnostics.length);
});

it("maps reviewed category paths and rejects missing or changed source identities", () => {
  const input = snapshot();
  input.products[0].categories = [{ id: 17, name: "Mugs", slug: "mugs" }];
  input.categoryMappings = [
    { sourceId: 17, sourceName: "Mugs", sourceSlug: "mugs", path: ["Home", "Cups, mugs"] },
  ];
  const report = planWooProductCsv(input, options);
  assert.deepEqual(report.diagnostics, []);
  const parsed = parseProductCsvImport(report.csv, undefined, "kg");
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.rows[0].categories, [["Home", "Cups, mugs"]]);
  input.products[0].categories[0].slug = "changed";
  assert.equal(planWooProductCsv(input, options).csv, null);
  input.products[0].categories[0].slug = "mugs";
  input.products[0].categories.push({ id: 17, name: "Mugs", slug: "mugs" });
  assert.equal(planWooProductCsv(input, options).csv, null);
  input.products[0].categories.pop();
  input.categoryMappings = [];
  assert.equal(planWooProductCsv(input, options).csv, null);
});

it("rejects ambiguous or unsafe category mappings before producing CSV", () => {
  const input = snapshot();
  input.categoryMappings = [
    { sourceId: 17, sourceName: "Mugs", sourceSlug: "mugs", path: ["Home", "Mugs"] },
    { sourceId: 18, sourceName: "Cups", sourceSlug: "cups", path: ["Home", "Mugs"] },
  ];
  assert.throws(() => planWooProductCsv(input, options), /distinct target paths/);
  input.categoryMappings[1].path = ["home", "Cups"];
  assert.throws(() => planWooProductCsv(input, options), /consistent capitalization/);
  input.categoryMappings.pop();
  input.categoryMappings[0].path = ["Home > Other"];
  assert.throws(() => planWooProductCsv(input, options), /Invalid or duplicate/);
});

it("maps reviewed tags and rejects unknown or changed references", () => {
  const input = snapshot();
  input.products[0].tags = [{ id: 21, name: "Gift", slug: "gift" }];
  input.tagMappings = [
    { sourceId: 21, sourceName: "Gift", sourceSlug: "gift", targetName: "Gift, wrap" },
  ];
  const report = planWooProductCsv(input, options);
  assert.deepEqual(report.diagnostics, []);
  assert.deepEqual(parseProductCsvImport(report.csv, undefined, "kg").rows[0].tags, ["Gift, wrap"]);
  input.products[0].tags[0].name = "Changed";
  assert.equal(planWooProductCsv(input, options).csv, null);
});
