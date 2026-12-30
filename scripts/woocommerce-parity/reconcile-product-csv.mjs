import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { parseProductCsvImport } from "../../packages/core/src/product-csv-import.ts";

const fields = [
  "name",
  "productType",
  "externalUrl",
  "externalButtonText",
  "externalPriceEnabled",
  "groupedProducts",
  "upsells",
  "crossSells",
  "slug",
  "mpn",
  "gtin",
  "published",
  "virtual",
  "currency",
  "regularPriceCents",
  "salePriceEnabled",
  "salePriceCents",
  "saleStartsOn",
  "saleEndsOn",
  "costCents",
  "catalogVisibility",
  "description",
  "shortDescription",
  "purchaseNote",
  "featured",
  "customsCommodityCode",
  "customsCountryOfOrigin",
  "customsDescription",
  "taxStatus",
  "taxClass",
  "trackInventory",
  "inventory",
  "stockStatus",
  "backorders",
  "lowStockAmount",
  "soldIndividually",
  "reviewsEnabled",
  "categories",
  "tags",
  "shippingClass",
  "weight",
  "dimensions",
  "images",
  "menuOrder",
];

function normalized(row, field) {
  if (row.productType !== "simple") {
    if (field === "trackInventory" || field === "soldIndividually") {
      return row[field] ?? false;
    }
    if (field === "reviewsEnabled") {
      return row[field] ?? true;
    }
    if (field === "stockStatus") {
      return row[field] ?? (row.productType === "external" ? "in_stock" : "");
    }
  }
  if (field === "weight") {
    return row.weight === undefined || row.weight === "" ? null : Number(row.weight);
  }
  if (field === "dimensions") {
    return Object.fromEntries(
      ["length", "width", "height"].map((axis) => [
        axis,
        row.dimensions?.[axis] === undefined || row.dimensions[axis] === ""
          ? null
          : Number(row.dimensions[axis]),
      ]),
    );
  }
  if (field === "images") {
    return row.images ?? [];
  }
  if (field === "inventory") {
    return row.trackInventory ? (row.inventory ?? 0) : null;
  }
  if (field === "lowStockAmount") {
    return row.lowStockAmount ?? null;
  }
  if (field === "featured" || field === "externalPriceEnabled") {
    return row[field] ?? false;
  }
  if (field === "costCents" || field === "menuOrder") {
    return row[field] ?? 0;
  }
  if (["categories", "tags", "groupedProducts", "upsells", "crossSells"].includes(field)) {
    return row[field] ?? [];
  }
  if (field === "catalogVisibility") {
    return row[field] ?? "visible";
  }
  if (field === "taxStatus") {
    return row[field] ?? "taxable";
  }
  return row[field] ?? "";
}

function addPrice(totals, row) {
  const sum = (totals[row.currency] ?? 0) + row.regularPriceCents;
  if (!Number.isSafeInteger(sum)) {
    throw new Error("Currency totals exceed the supported range.");
  }
  totals[row.currency] = sum;
}

/**
 * Compare a converted product CSV with an authenticated CMS export response.
 * This is a local comparison of supplied files and performs no store writes.
 */
export function reconcileProductCsv(expectedCsv, exportResponse) {
  const responses = Array.isArray(exportResponse) ? exportResponse : [exportResponse];
  const targets = responses.map((response) => response?.result ?? response);
  if (
    typeof expectedCsv !== "string" ||
    !targets.length ||
    targets.length > 5000 ||
    targets.some(
      (target) =>
        typeof target?.csv !== "string" ||
        !Number.isSafeInteger(target.count) ||
        target.count < 0 ||
        !Array.isArray(target.unsupported) ||
        !Array.isArray(target.omissions),
    )
  ) {
    throw new Error("Expected a product CSV and complete CMS product export responses.");
  }

  const expected = parseProductCsvImport(expectedCsv, undefined, "kg");
  const batches = targets.map((target) => parseProductCsvImport(target.csv, undefined, "kg"));
  const actualRows = batches.flatMap((batch) => batch.rows);
  const blockers = [];
  if (expected.errors.length) {
    blockers.push("invalid_expected_csv");
  }
  if (batches.some((batch) => batch.errors.length)) {
    blockers.push("invalid_target_csv");
  }
  if (targets.some((target) => target.unsupported.length)) {
    blockers.push("target_unsupported_products");
  }
  if (targets.some((target) => target.omissions.length)) {
    blockers.push("target_omitted_fields");
  }
  if (
    batches.some(
      (batch, index) => batch.errors.length === 0 && batch.rows.length !== targets[index].count,
    )
  ) {
    blockers.push("target_count_mismatch");
  }
  if (new Set(actualRows.map((row) => row.sku)).size !== actualRows.length) {
    blockers.push("duplicate_target_sku");
  }
  if (actualRows.length > 5000) {
    blockers.push("target_row_limit_exceeded");
  }
  if (!expected.errors.length && !expected.rows.length) {
    blockers.push("empty_expected_csv");
  }

  const report = {
    scope: "product-csv-fields",
    reconciled: false,
    blockers,
    counts: {
      expected: expected.rows.length,
      target: actualRows.length,
      matched: 0,
      missing: 0,
      different: 0,
      extra: 0,
    },
    regularPriceMinorUnits: { expected: {}, matchedTarget: {} },
    differences: [],
  };
  if (
    expected.errors.length ||
    blockers.includes("invalid_target_csv") ||
    blockers.includes("duplicate_target_sku") ||
    blockers.includes("target_row_limit_exceeded")
  ) {
    return report;
  }

  const targetBySku = new Map(actualRows.map((row) => [row.sku, row]));
  const expectedSkus = new Set(expected.rows.map((row) => row.sku));
  for (const row of expected.rows) {
    addPrice(report.regularPriceMinorUnits.expected, row);
    const match = targetBySku.get(row.sku);
    if (!match) {
      report.counts.missing++;
      report.differences.push({ expectedRow: row.row, fields: ["missing_product"] });
      continue;
    }
    report.counts.matched++;
    addPrice(report.regularPriceMinorUnits.matchedTarget, match);
    const changed = fields.filter(
      (field) =>
        (field !== "slug" || Boolean(row.slug)) &&
        JSON.stringify(normalized(row, field)) !== JSON.stringify(normalized(match, field)),
    );
    if (changed.length) {
      report.counts.different++;
      report.differences.push({ expectedRow: row.row, fields: changed });
    }
  }
  report.counts.extra = actualRows.filter((row) => !expectedSkus.has(row.sku)).length;
  report.reconciled =
    blockers.length === 0 &&
    report.counts.missing === 0 &&
    report.counts.different === 0 &&
    report.counts.extra === 0;
  return report;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length !== 4 || args[0] !== "--expected" || args[2] !== "--target") {
    throw new Error("Invalid arguments.");
  }
  const [expected, target] = await Promise.all([
    readFile(args[1], "utf8"),
    readFile(args[3], "utf8"),
  ]);
  const report = reconcileProductCsv(expected, JSON.parse(target));
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  if (!report.reconciled) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    process.stderr.write(
      "Unable to reconcile. Supply --expected products.csv --target cms-export.json.\n",
    );
    process.exitCode = 2;
  });
}
