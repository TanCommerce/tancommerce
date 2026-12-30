import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { wooAddOnMigrationOptionsSchema } from "../../packages/product-add-ons/src/woo-addon-migration.ts";
import { tokenizeProductCsv } from "../../packages/core/src/product-csv-import.ts";
import {
  PRODUCT_CSV_MAX_BYTES,
  PRODUCT_CSV_MAX_ROWS,
} from "../../packages/core/src/product-csv.ts";
import { importWooAddOnMeta } from "../../packages/product-add-ons/src/woo-addon-meta.ts";
import { addOnGroupSchema } from "../../packages/product-add-ons/src/rules.ts";

/** Preview product-scoped groups only. No CMS writes or automatic activation. */
export function planWooAddOnCsv(csv, options) {
  const config = wooAddOnMigrationOptionsSchema.parse(options);
  if (new TextEncoder().encode(csv).byteLength > PRODUCT_CSV_MAX_BYTES) {
    throw new Error("CSV exceeds the supported size.");
  }
  const parsed = tokenizeProductCsv(csv.replace(/^\uFEFF/, ""));
  if (parsed.issue) {
    throw new Error("Invalid CSV.");
  }
  const [header, ...rows] = parsed.records;
  const names =
    header?.cells.map((cell) => cell.trim().toLowerCase().replaceAll(/\s+/g, " ")) ?? [];
  if (
    !rows.length ||
    rows.length > PRODUCT_CSV_MAX_ROWS ||
    new Set(names).size !== names.length ||
    ["id", "type", "meta: _product_addons"].some((name) => !names.includes(name))
  ) {
    throw new Error("Expected unique ID, Type and Meta: _product_addons columns.");
  }
  const sourceIds = new Set();
  const targetIds = new Set();
  for (const mapping of config.mappings) {
    if (sourceIds.has(mapping.sourceProductId) || targetIds.has(mapping.productId)) {
      throw new Error("Duplicate product mapping.");
    }
    sourceIds.add(mapping.sourceProductId);
    targetIds.add(mapping.productId);
  }
  const seen = new Set();
  const groups = [];
  const diagnostics = [];
  for (const { cells, row } of rows) {
    if (cells.length !== names.length) {
      diagnostics.push({ row, error: "row_width" });
      continue;
    }
    const id = cells[names.indexOf("id")]?.trim();
    const cell = cells[names.indexOf("meta: _product_addons")]?.trim();
    const type = cells[names.indexOf("type")]?.split(",")[0]?.trim().toLowerCase();
    if (!id || !/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)) || seen.has(id)) {
      diagnostics.push({ row, error: "invalid_or_duplicate_id" });
      continue;
    }
    seen.add(id);
    if (!cell) {
      if (sourceIds.has(Number(id))) {
        diagnostics.push({ row, error: "mapped_product_without_metadata" });
      }
      continue;
    }
    const mapping = config.mappings.find(({ sourceProductId }) => sourceProductId === Number(id));
    if (!mapping || !["simple", "variable"].includes(type)) {
      diagnostics.push({ row, error: "unsupported_type_or_missing_mapping" });
      continue;
    }
    try {
      const fields = importWooAddOnMeta(cell, config);
      const group = addOnGroupSchema.parse({
        id: `woo-product-addons-${id}`,
        name: `WooCommerce product ${id} add-ons`,
        scope: "product",
        productId: mapping.productId,
        excludeGlobal: mapping.excludeGlobal,
        enabled: false,
        fields,
      });
      groups.push(group);
    } catch {
      diagnostics.push({ row, error: "unsupported_metadata" });
    }
  }
  if (config.mappings.some(({ sourceProductId }) => !seen.has(String(sourceProductId)))) {
    diagnostics.push({ row: null, error: "mapping_source_missing" });
  }
  return {
    woocommerceVersion: config.woocommerceVersion,
    currency: config.currency,
    groups: diagnostics.length ? [] : groups,
    diagnostics,
    readyForReview: diagnostics.length === 0,
  };
}

async function main() {
  const [manifest, ...extra] = process.argv.slice(2);
  if (!manifest || extra.length) {
    throw new Error("Expected a manifest path.");
  }
  const input = JSON.parse(await readFile(manifest, "utf8"));
  const { csvPath, ...options } = input;
  const csv = await readFile(new URL(csvPath, pathToFileURL(manifest)), "utf8");
  const plan = planWooAddOnCsv(csv, options);
  process.stdout.write(JSON.stringify(plan, null, 2) + "\n");
  if (!plan.readyForReview) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    process.stderr.write("Unable to validate add-on CSV inputs.\n");
    process.exitCode = 2;
  });
}
