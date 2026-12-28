import { formatCurrencyDecimal } from "./currency-minor-units.ts";
import { defaultStoreDimensionUnit } from "./dimension-unit.ts";
import type { StoreDimensionUnit } from "./dimension-unit.ts";
import type { StoreWeightUnit } from "./weight-unit.ts";

/** WooCommerce 11.4.1 product CSV default columns, plus a TanCommerce currency column. */
const productCsvColumnNames = [
  "ID",
  "Type",
  "SKU",
  "GTIN, UPC, EAN, or ISBN",
  "MPN",
  "Name",
  "Published",
  "Is featured?",
  "Visibility in catalog",
  "Short description",
  "Description",
  "Date sale price starts",
  "Date sale price ends",
  "Tax status",
  "Tax class",
  "In stock?",
  "Stock",
  "Low stock amount",
  "Backorders allowed?",
  "Sold individually?",
  "Length (cm)",
  "Width (cm)",
  "Height (cm)",
  "Allow customer reviews?",
  "Purchase note",
  "Sale price",
  "Regular price",
  "Categories",
  "Tags",
  "Shipping class",
  "Images",
  "Download limit",
  "Download expiry days",
  "Parent",
  "Grouped products",
  "Upsells",
  "Cross-sells",
  "External URL",
  "Button text",
  "Position",
  "Commodity code (HS code)",
  "Country of origin",
  "Customs description",
  "Cost of goods",
] as const;

export const PRODUCT_CSV_MAX_BYTES = 1_048_576;
export const PRODUCT_CSV_MAX_ROWS = 5000;

export type ProductCsvRecord = Readonly<Record<string, string>>;

export function productCsvHeaders(
  weightUnit: StoreWeightUnit,
  customMetaColumns: ReadonlyArray<string> = [],
  dimensionUnit: StoreDimensionUnit = defaultStoreDimensionUnit,
) {
  const headers: Array<string> = [...productCsvColumnNames];
  headers.splice(20, 0, `Weight (${weightUnit})`);
  for (const axis of ["Length", "Width", "Height"]) {
    const index = headers.indexOf(`${axis} (cm)`);
    headers[index] = `${axis} (${dimensionUnit})`;
  }
  headers.push("TanCommerce currency", "TanCommerce slug");
  const seen = new Set<string>();
  for (const column of customMetaColumns) {
    if (!/^Meta: [A-Za-z0-9_-]{1,120}$/.test(column) || seen.has(column)) {
      throw new TypeError("Product CSV extension columns must be unique WooCommerce meta keys.");
    }
    seen.add(column);
  }
  headers.push(...customMetaColumns);
  return headers;
}

export const PRODUCT_CSV_HEADERS: ReadonlyArray<string> = Object.freeze(productCsvHeaders("kg"));

/** Match WooCommerce's CSV description newline escaping. */
export function encodeWooCsvDescription(value: string) {
  return value.replaceAll(String.raw`\n`, String.raw`\\n`).replaceAll("\n", String.raw`\n`);
}

export function decodeWooCsvDescription(value: string) {
  return value
    .split(String.raw`\\n`)
    .map((part) => part.replaceAll(String.raw`\n`, "\n"))
    .join(String.raw`\n`);
}

function isSpreadsheetFormula(value: string) {
  return /^[=+\-@]/.test(value.trimStart());
}

function escapeCsv(value: string) {
  const numericCell = /^-?\d+(?:\.\d+)?$/.test(value.trim());
  if (isSpreadsheetFormula(value) && !numericCell) {
    throw new TypeError(
      "Product data beginning with a spreadsheet formula marker cannot be exported.",
    );
  }
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** Format a validated minor-unit catalog price without a locale-dependent separator. */
export function formatProductCsvPrice(amount: number, currency = "USD") {
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw new TypeError("Product price must be a non-negative whole number of minor units.");
  }
  return formatCurrencyDecimal(amount, currency);
}

/** Serialize a bounded set of product CSV rows using explicit column names. */
export function serializeProductCsvColumns(
  headers: ReadonlyArray<string>,
  rows: ReadonlyArray<ProductCsvRecord>,
) {
  if (rows.length > PRODUCT_CSV_MAX_ROWS) {
    throw new RangeError(`At most ${PRODUCT_CSV_MAX_ROWS} products can be exported at once.`);
  }
  const csv =
    [
      headers.map(escapeCsv).join(","),
      ...rows.map((row) => headers.map((header) => escapeCsv(row[header] ?? "")).join(",")),
    ].join("\n") + "\n";
  if (new TextEncoder().encode(csv).byteLength > PRODUCT_CSV_MAX_BYTES) {
    throw new RangeError(`Product export exceeds the ${PRODUCT_CSV_MAX_BYTES}-byte CSV limit.`);
  }
  return csv;
}

/** Serialize supported product rows using WooCommerce's stable default column order. */
export function serializeProductCsv(
  rows: ReadonlyArray<ProductCsvRecord>,
  weightUnit: StoreWeightUnit = "kg",
  customMetaColumns: ReadonlyArray<string> = [],
  dimensionUnit: StoreDimensionUnit = defaultStoreDimensionUnit,
) {
  return serializeProductCsvColumns(
    productCsvHeaders(weightUnit, customMetaColumns, dimensionUnit),
    rows,
  );
}
