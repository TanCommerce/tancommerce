import { parseProductMediaCsv } from "./product-media.ts";
import { storeTimeZoneSchema } from "./sale-pricing.ts";
import { safeExternalUrl } from "./external-product.ts";
import { normalizeProductCustomsField, productCustomsCsvColumns } from "./product-customs.ts";
import type { ProductCustomsField } from "./product-customs.ts";
import { currencyMinorUnitDigits } from "./currency-minor-units.ts";
import { defaultStoreDimensionUnit, storeDimensionUnitSchema } from "./dimension-unit.ts";
import type { StoreDimensionUnit } from "./dimension-unit.ts";
import { catalogCurrencies } from "./collections/index.ts";
import { posBarcodeSchema } from "./pos-barcode.ts";
import type { StoreWeightUnit } from "./weight-unit.ts";
import {
  decodeWooCsvDescription,
  PRODUCT_CSV_MAX_BYTES,
  PRODUCT_CSV_MAX_ROWS,
} from "./product-csv.ts";

export type ProductCsvImportIssue = Readonly<{
  row: number;
  field: string;
  message: string;
}>;

export type ProductCsvImportRow = Readonly<{
  row: number;
  sku: string;
  productType: "simple" | "external" | "grouped";
  externalPriceEnabled?: boolean;
  externalUrl?: string;
  externalButtonText?: string;
  groupedProducts?: ReadonlyArray<string>;
  images?: ReadonlyArray<string>;
  name: string;
  slug?: string;
  mpn: string;
  gtin?: string;
  published: boolean;
  virtual: boolean;
  currency: (typeof catalogCurrencies)[number];
  regularPriceCents: number;
  costCents?: number;
  salePriceEnabled: boolean;
  salePriceCents: string;
  saleStartsOn?: string;
  saleEndsOn?: string;
  saleTimeZone?: string;
  catalogVisibility?: "visible" | "catalog" | "search" | "hidden";
  description?: string;
  purchaseNote?: string;
  customsCommodityCode?: string;
  customsCountryOfOrigin?: string;
  customsDescription?: string;
  shortDescription?: string;
  featured?: boolean;
  taxStatus?: "taxable" | "shipping" | "none";
  taxClass?: string;
  inventory?: number;
  trackInventory?: boolean;
  stockStatus?: "in_stock" | "out_of_stock" | "on_backorder";
  backorders?: "no" | "notify" | "allow";
  lowStockAmount?: number;
  soldIndividually?: boolean;
  reviewsEnabled?: boolean;
  categories?: ReadonlyArray<ReadonlyArray<string>>;
  tags?: ReadonlyArray<string>;
  upsells?: ReadonlyArray<string>;
  crossSells?: ReadonlyArray<string>;
  shippingClass?: string;
  weight?: string;
  dimensions?: Partial<Record<"length" | "width" | "height", string>>;
  menuOrder?: number;
  customMeta?: Readonly<Record<string, string>>;
  present: ReadonlyArray<string>;
}>;

type CsvRecord = Readonly<{ row: number; cells: ReadonlyArray<string> }>;
type CsvParseResult = Readonly<{ records: Array<CsvRecord>; issue?: ProductCsvImportIssue }>;

const CURRENCY_SET = new Set<string>(catalogCurrencies);
function isCatalogCurrency(value: string): value is ProductCsvImportRow["currency"] {
  return CURRENCY_SET.has(value);
}

function isCatalogVisibility(
  value: string,
): value is NonNullable<ProductCsvImportRow["catalogVisibility"]> {
  return value === "visible" || value === "catalog" || value === "search" || value === "hidden";
}

function isTaxStatus(value: string): value is NonNullable<ProductCsvImportRow["taxStatus"]> {
  return value === "taxable" || value === "shipping" || value === "none";
}
const HEADER_ALIASES = new Map<string, string>([
  ["name", "Name"],
  ["tancommerce slug", "TanCommerce slug"],
  ["sku", "SKU"],
  ["type", "Type"],
  ["published", "Published"],
  ["regular price", "Regular price"],
  ["cost of goods", "Cost of goods"],
  ["sale price", "Sale price"],
  ["date sale price starts", "Date sale price starts"],
  ["date sale price ends", "Date sale price ends"],
  ["tancommerce sale time zone", "TanCommerce sale time zone"],
  ["tancommerce currency", "TanCommerce currency"],
  ["visibility in catalog", "Visibility in catalog"],
  ["description", "Description"],
  ["tax status", "Tax status"],
  ["tax class", "Tax class"],
  ["in stock?", "In stock?"],
  ["stock", "Stock"],
  ["low stock amount", "Low stock amount"],
  ["backorders allowed?", "Backorders allowed?"],
  ["sold individually?", "Sold individually?"],
  ["allow customer reviews?", "Allow customer reviews?"],
  ["categories", "Categories"],
  ["tags", "Tags"],
  ["shipping class", "Shipping class"],
  ["position", "Position"],
  ["id", "ID"],
  ["gtin, upc, ean, or isbn", "GTIN, UPC, EAN, or ISBN"],
  ["mpn", "MPN"],
  ["is featured?", "Is featured?"],
  ["short description", "Short description"],
  ["purchase note", "Purchase note"],
  ["length (cm)", "Length (cm)"],
  ["width (cm)", "Width (cm)"],
  ["height (cm)", "Height (cm)"],
  ["images", "Images"],
  ["parent", "Parent"],
  ["grouped products", "Grouped products"],
  ["upsells", "Upsells"],
  ["cross-sells", "Cross-sells"],
  ["external url", "External URL"],
  ["button text", "Button text"],
  ["commodity code (hs code)", "Commodity code (HS code)"],
  ["country of origin", "Country of origin"],
  ["customs description", "Customs description"],
]);

const SUPPORTED_FIELDS = new Set([
  "TanCommerce sale time zone",
  "Name",
  "TanCommerce slug",
  "MPN",
  "GTIN, UPC, EAN, or ISBN",
  "SKU",
  "Type",
  "Published",
  "Regular price",
  "Cost of goods",
  "Sale price",
  "Date sale price starts",
  "Date sale price ends",
  "TanCommerce currency",
  "Visibility in catalog",
  "Description",
  "Purchase note",
  "Short description",
  "Is featured?",
  ...Object.keys(productCustomsCsvColumns),
  "Tax status",
  "Tax class",
  "In stock?",
  "Stock",
  "Low stock amount",
  "Backorders allowed?",
  "Sold individually?",
  "Allow customer reviews?",
  "Categories",
  "Tags",
  "Shipping class",
  "Position",
  "ID",
  "Upsells",
  "Cross-sells",
  "External URL",
  "Button text",
  "Grouped products",
]);

const UNSUPPORTED_REFERENCE_COLUMNS = new Set([
  "Parent",
  "Commodity code (HS code)",
  "Country of origin",
  "Customs description",
]);

export function tokenizeProductCsv(source: string): CsvParseResult {
  const records: Array<CsvRecord> = [];
  let cells: Array<string> = [];
  let value = "";
  let line = 1;
  let recordLine = 1;
  let quoted = false;
  let quoteClosed = false;

  const finishRecord = () => {
    cells.push(value);
    if (cells.some((cell) => cell !== "")) {
      records.push({ row: recordLine, cells });
    }
    cells = [];
    value = "";
    quoteClosed = false;
  };

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (character === undefined) {
      continue;
    }
    if (quoted) {
      if (character === '"') {
        if (source[index + 1] === '"') {
          value += '"';
          index += 1;
        } else {
          quoted = false;
          quoteClosed = true;
        }
      } else {
        value += character;
        if (character === "\n" || (character === "\r" && source[index + 1] !== "\n")) {
          line += 1;
        }
      }
      continue;
    }

    if (quoteClosed) {
      if (character === " " || character === "\t") {
        continue;
      }
      if (character === ",") {
        cells.push(value);
        value = "";
        quoteClosed = false;
        continue;
      }
      if (character === "\n" || character === "\r") {
        finishRecord();
        if (character === "\r" && source[index + 1] === "\n") {
          index += 1;
        }
        line += 1;
        recordLine = line;
        continue;
      }
      return {
        records,
        issue: { row: line, field: "csv", message: "Unexpected text follows a quoted CSV field." },
      };
    }

    if (character === '"') {
      if (value !== "") {
        return {
          records,
          issue: { row: line, field: "csv", message: "A quote must begin a CSV field." },
        };
      }
      quoted = true;
    } else if (character === ",") {
      cells.push(value);
      value = "";
    } else if (character === "\n" || character === "\r") {
      finishRecord();
      if (character === "\r" && source[index + 1] === "\n") {
        index += 1;
      }
      line += 1;
      recordLine = line;
    } else {
      value += character;
    }
  }

  if (quoted) {
    return {
      records,
      issue: { row: line, field: "csv", message: "A quoted CSV field is not closed." },
    };
  }
  if (cells.length > 0 || value !== "" || quoteClosed) {
    finishRecord();
  }
  return { records };
}

function normalizedHeader(value: string) {
  return value.trim().toLowerCase().replaceAll(/\s+/g, " ");
}

function safeCell(value: string) {
  const trimmed = value.trimStart();
  if (/^[=+\-@]/.test(trimmed) && !/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    return false;
  }
  return true;
}

export function parseProductCsvMoney(value: string, digits: number): number | undefined {
  const match = /^(0|[1-9]\d*)(?:\.(\d+))?$/.exec(value.trim());
  if (!match || (match[2]?.length ?? 0) > digits) {
    return undefined;
  }
  const result = Number(match[1] + (match[2] ?? "").padEnd(digits, "0"));
  return Number.isSafeInteger(result) ? result : undefined;
}

function parseInteger(value: string): number | undefined {
  if (!/^\d+$/.test(value.trim())) {
    return undefined;
  }
  const parsed = Number(value.trim());
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

function parseBoolean(value: string): boolean | undefined {
  switch (value.trim().toLowerCase()) {
    case "1":
    case "true":
    case "yes":
      return true;
    case "0":
    case "false":
    case "no":
      return false;
    default:
      return undefined;
  }
}

function parsePublished(value: string): boolean | undefined {
  switch (value.trim().toLowerCase()) {
    case "1":
    case "true":
      return true;
    case "-1":
    case "false":
      return false;
    default:
      return undefined;
  }
}

function parseType(
  value: string,
): { type: "simple" | "external" | "grouped"; virtual: boolean } | undefined {
  const values = value
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  if (values.length === 0) {
    return undefined;
  }
  const productTypes = values.filter((item) => item !== "virtual");
  if (
    productTypes.length > 1 ||
    (productTypes[0] && !["simple", "external", "grouped"].includes(productTypes[0]))
  ) {
    return undefined;
  }
  if (
    values.some((item) => !["simple", "external", "grouped", "virtual"].includes(item)) ||
    (["external", "grouped"].includes(productTypes[0] ?? "") && values.includes("virtual"))
  ) {
    return undefined;
  }
  return {
    type:
      productTypes[0] === "external"
        ? "external"
        : productTypes[0] === "grouped"
          ? "grouped"
          : "simple",
    virtual: values.includes("virtual"),
  };
}

function parseTaxonomyNames(value: string): Array<string> | undefined {
  const names: Array<string> = [];
  let current = "";
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (character === "\\") {
      if (value[index + 1] !== ",") {
        return undefined;
      }
      current += ",";
      index += 1;
    } else if (character === ",") {
      if (current.trim()) {
        names.push(current.trim());
      }
      current = "";
    } else {
      current += character;
    }
  }
  if (current.trim()) {
    names.push(current.trim());
  }
  return names;
}

function parseCategories(value: string): Array<Array<string>> | undefined {
  const paths = parseTaxonomyNames(value);
  if (!paths) {
    return undefined;
  }
  const result: Array<Array<string>> = [];
  for (const path of paths) {
    const parts = path.split(" > ").map((part) => part.trim());
    if (
      parts.length === 0 ||
      parts.length > 32 ||
      parts.some((part) => !part || part.includes(">"))
    ) {
      return undefined;
    }
    result.push(parts);
  }
  return result;
}

function parseDate(value: string): string | undefined {
  if (!value.trim()) {
    return "";
  }
  const date = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return undefined;
  }
  const parsed = new Date(`${date}T00:00:00.000Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === date
    ? date
    : undefined;
}

function parseWeightUnit(header: string): StoreWeightUnit | undefined {
  const match = /^weight \((kg|g|lbs|oz)\)$/i.exec(header.trim());
  const unit = match?.[1]?.toLowerCase();
  if (unit === "kg" || unit === "g" || unit === "lbs" || unit === "oz") {
    return unit;
  }
  return undefined;
}

function parseDimensionHeader(header: string) {
  const match = /^(length|width|height) \((m|cm|mm|in|yd)\)$/i.exec(header.trim());
  const unit = storeDimensionUnitSchema.safeParse(match?.[2]?.toLowerCase());
  const axis = match?.[1]?.toLowerCase();
  if (!unit.success || (axis !== "length" && axis !== "width" && axis !== "height")) {
    return undefined;
  }
  return { axis, unit: unit.data };
}

function convertDimension(value: string, from: StoreDimensionUnit, to: StoreDimensionUnit) {
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) || !Number.isFinite(Number(value))) {
    return undefined;
  }
  if (from === to) {
    return value;
  }
  const meters: Record<StoreDimensionUnit, number> = {
    m: 1,
    cm: 0.01,
    mm: 0.001,
    in: 0.0254,
    yd: 0.9144,
  };
  const converted = (Number(value) * meters[from]) / meters[to];
  if (!Number.isFinite(converted) || converted < 0 || converted >= 1e21) {
    return undefined;
  }
  const rounded = Number(converted.toFixed(6));
  if (converted > 0 && rounded === 0) {
    return undefined;
  }
  return rounded.toFixed(6).replace(/\.?0+$/, "") || "0";
}

function convertWeight(value: string, from: StoreWeightUnit, to: StoreWeightUnit) {
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim())) {
    return undefined;
  }
  const kgFactors: Record<StoreWeightUnit, number> = {
    kg: 1,
    g: 0.001,
    lbs: 0.45359237,
    oz: 0.028349523125,
  };
  const converted = (Number(value) * kgFactors[from]) / kgFactors[to];
  if (!Number.isFinite(converted) || converted < 0 || converted >= 1e21) {
    return undefined;
  }
  const rounded = Number(converted.toFixed(6));
  if (converted > 0 && rounded === 0) {
    return undefined;
  }
  return rounded.toString();
}

/** Parse the supported simple-product subset of WooCommerce 11.4.1 product CSV. */
export function parseProductCsvImport(
  input: string,
  defaultCurrency?: string,
  targetWeightUnit?: StoreWeightUnit,
  supportedCustomMetaColumns: ReadonlyArray<string> = [],
  targetDimensionUnit: StoreDimensionUnit = defaultStoreDimensionUnit,
): { rows: Array<ProductCsvImportRow>; errors: Array<ProductCsvImportIssue> } {
  if (typeof input !== "string" || input.length === 0) {
    return {
      rows: [],
      errors: [{ row: 1, field: "csv", message: "Choose a non-empty product CSV file." }],
    };
  }
  if (new TextEncoder().encode(input).byteLength > PRODUCT_CSV_MAX_BYTES) {
    return {
      rows: [],
      errors: [
        {
          row: 1,
          field: "csv",
          message: `The CSV exceeds the ${PRODUCT_CSV_MAX_BYTES}-byte import limit.`,
        },
      ],
    };
  }

  const source = input.startsWith("\uFEFF") ? input.slice(1) : input;
  const parsed = tokenizeProductCsv(source);
  const errors: Array<ProductCsvImportIssue> = parsed.issue ? [parsed.issue] : [];
  const [header, ...data] = parsed.records;
  if (!header) {
    return {
      rows: [],
      errors: [{ row: 1, field: "header", message: "A product CSV header row is required." }],
    };
  }

  const columns: Array<string | undefined> = [];
  const seen = new Set<string>();
  const allowedCustomMetaColumns = new Set(supportedCustomMetaColumns);
  const dimensionAxes = new Set<string>();
  for (const cell of header.cells) {
    const normalized = normalizedHeader(cell);
    const known = HEADER_ALIASES.get(normalized);
    const weightUnit = parseWeightUnit(cell);
    const dimension = parseDimensionHeader(cell);
    if (dimension) {
      if (dimensionAxes.has(dimension.axis)) {
        errors.push({
          row: 1,
          field: "header",
          message: `The ${dimension.axis} dimension appears more than once.`,
        });
      }
      dimensionAxes.add(dimension.axis);
    }
    const customMetaMatch = /^meta:\s*(.+)$/i.exec(cell.trim());
    const customMetaColumn = customMetaMatch?.[1]?.trim()
      ? `Meta: ${customMetaMatch[1].trim()}`
      : undefined;
    const canonical =
      known ??
      (weightUnit ? `Weight (${weightUnit})` : undefined) ??
      (dimension
        ? `${dimension.axis[0]?.toUpperCase()}${dimension.axis.slice(1)} (${dimension.unit})`
        : undefined) ??
      (customMetaColumn && allowedCustomMetaColumns.has(customMetaColumn)
        ? customMetaColumn
        : undefined);
    columns.push(canonical);
    if (canonical) {
      if (seen.has(canonical)) {
        errors.push({
          row: 1,
          field: "header",
          message: `The ${canonical} column appears more than once.`,
        });
      }
      seen.add(canonical);
    }
  }

  for (const required of ["Type", "SKU", "Name", "Published", "Regular price"]) {
    if (!seen.has(required)) {
      errors.push({ row: 1, field: "header", message: `The ${required} column is required.` });
    }
  }
  if (data.length > PRODUCT_CSV_MAX_ROWS) {
    errors.push({
      row: PRODUCT_CSV_MAX_ROWS + 2,
      field: "csv",
      message: `The CSV exceeds the ${PRODUCT_CSV_MAX_ROWS}-row import limit.`,
    });
  }
  const fallback = defaultCurrency?.trim().toUpperCase();
  if (fallback && !CURRENCY_SET.has(fallback)) {
    errors.push({ row: 1, field: "currency", message: "Choose a supported fallback currency." });
  }
  const weightColumnIndex = columns.findIndex((column) => column?.startsWith("Weight ("));
  const weightColumn = weightColumnIndex >= 0 ? header.cells[weightColumnIndex] : undefined;
  const weightSourceUnit = weightColumn ? parseWeightUnit(weightColumn) : undefined;
  const customMetaColumns = columns.filter(
    (column): column is string => column !== undefined && allowedCustomMetaColumns.has(column),
  );

  const rows: Array<ProductCsvImportRow> = [];
  const seenSkus = new Set<string>();
  const seenSlugs = new Set<string>();
  for (const record of data) {
    if (record.cells.length !== header.cells.length) {
      errors.push({
        row: record.row,
        field: "columns",
        message: "Each product row must contain exactly the number of columns in the header.",
      });
      continue;
    }
    const values = new Map<string, string>();
    for (const [index, cell] of record.cells.entries()) {
      const column = columns[index];
      if (column) {
        values.set(column, cell);
      } else if (cell.trim()) {
        errors.push({
          row: record.row,
          field: header.cells[index] ?? "column",
          message: "This unrecognized non-empty column is not supported by this import slice.",
        });
      }
      if (column && !safeCell(cell) && column !== "Published") {
        errors.push({
          row: record.row,
          field: column,
          message: "Spreadsheet formula-like values are not accepted.",
        });
      }
    }

    const get = (field: string) => values.get(field) ?? "";
    const supplied = [...values.keys()];
    for (const [index, column] of columns.entries()) {
      if (
        !column ||
        SUPPORTED_FIELDS.has(column) ||
        parseWeightUnit(header.cells[index] ?? "") ||
        parseDimensionHeader(header.cells[index] ?? "")
      ) {
        continue;
      }
      const value = record.cells[index] ?? "";
      if (UNSUPPORTED_REFERENCE_COLUMNS.has(column) && value.trim()) {
        errors.push({
          row: record.row,
          field: column,
          message: "This WooCommerce field is not represented by TanCommerce and blocks this row.",
        });
      }
    }

    const sku = get("SKU").trim();
    const gtin = get("GTIN, UPC, EAN, or ISBN").trim();
    if (gtin && !posBarcodeSchema.safeParse(gtin).success) {
      errors.push({
        row: record.row,
        field: "GTIN, UPC, EAN, or ISBN",
        message: "Use a numeric GTIN of 8, 12, 13 or 14 digits.",
      });
    }
    const name = get("Name").trim();
    const slug = get("TanCommerce slug").trim();
    if (slug && (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 96)) {
      errors.push({
        row: record.row,
        field: "TanCommerce slug",
        message: "Use a lowercase slug of at most 96 letters, digits and hyphens.",
      });
    } else if (slug && seenSlugs.has(slug)) {
      errors.push({
        row: record.row,
        field: "TanCommerce slug",
        message: "A slug may appear only once in an import file.",
      });
    } else if (slug) {
      seenSlugs.add(slug);
    }
    const published = parsePublished(get("Published"));
    const external = parseType(get("Type"))?.type === "external";
    const grouped = parseType(get("Type"))?.type === "grouped";
    const hasExternalPrice = Boolean(get("Regular price").trim());
    const rowCurrency =
      get("TanCommerce currency").trim().toUpperCase() ||
      fallback ||
      ((external || grouped) && !hasExternalPrice ? "USD" : "");
    if (!rowCurrency || !CURRENCY_SET.has(rowCurrency)) {
      errors.push({
        row: record.row,
        field: "currency",
        message:
          "Supply TanCommerce currency or choose a fallback currency for this WooCommerce file.",
      });
    }

    const digits =
      rowCurrency && isCatalogCurrency(rowCurrency) ? currencyMinorUnitDigits(rowCurrency) : 2;
    const regularPriceCents =
      (external || grouped) && !hasExternalPrice
        ? 0
        : parseProductCsvMoney(get("Regular price"), digits);
    const costCell = get("Cost of goods").trim();
    const costCents = costCell ? parseProductCsvMoney(costCell, digits) : undefined;
    const productType = parseType(get("Type"));
    if (!sku) {
      errors.push({
        row: record.row,
        field: "SKU",
        message: "A stable SKU is required for create and update matching.",
      });
    } else if (seenSkus.has(sku)) {
      errors.push({
        row: record.row,
        field: "SKU",
        message: "A SKU may appear only once in an import file.",
      });
    } else {
      seenSkus.add(sku);
    }
    if (!name) {
      errors.push({ row: record.row, field: "Name", message: "A product name is required." });
    }
    if (published === undefined) {
      errors.push({
        row: record.row,
        field: "Published",
        message:
          "Only published (1/true) and draft (-1/false) statuses are supported. Private and pending-review statuses are unsupported.",
      });
    }
    if (regularPriceCents === undefined) {
      errors.push({
        row: record.row,
        field: "Regular price",
        message: `Enter a non-negative price with at most ${digits} decimal places.`,
      });
    }
    if (costCell && costCents === undefined) {
      errors.push({
        row: record.row,
        field: "Cost of goods",
        message: `Enter a non-negative cost with at most ${digits} decimal places.`,
      });
    }
    if (!productType) {
      errors.push({
        row: record.row,
        field: "Type",
        message: "Choose simple, simple with virtual, external, or grouped.",
      });
    }

    const externalUrlText = get("External URL").trim();
    const externalUrl = safeExternalUrl(externalUrlText);
    const externalButtonText = get("Button text").trim();
    if (external && ((externalUrlText && !externalUrl) || (published && !externalUrl))) {
      errors.push({
        row: record.row,
        field: "External URL",
        message: "Enter an HTTP or HTTPS URL without credentials.",
      });
    }
    if (!external && (externalUrlText || externalButtonText)) {
      errors.push({
        row: record.row,
        field: "External URL",
        message: "External fields require an external product.",
      });
    }
    if (externalButtonText.length > 200) {
      errors.push({
        row: record.row,
        field: "Button text",
        message: "Use at most 200 characters.",
      });
    }
    if (
      external &&
      (get("Stock").trim() ||
        !["", "1", "true", "yes"].includes(get("In stock?").trim().toLowerCase()) ||
        !["", "0", "false", "no", "none"].includes(get("Backorders allowed?").trim().toLowerCase()))
    ) {
      errors.push({
        row: record.row,
        field: "Stock",
        message: "External products cannot manage stock or backorders.",
      });
    }
    if (
      grouped &&
      (hasExternalPrice ||
        get("Sale price").trim() ||
        get("Stock").trim() ||
        get("Date sale price starts").trim() ||
        get("Date sale price ends").trim())
    ) {
      errors.push({
        row: record.row,
        field: "Type",
        message: "Grouped products cannot have prices or stock.",
      });
    }
    const saleCell = get("Sale price").trim();
    const salePrice = saleCell ? parseProductCsvMoney(saleCell, digits) : undefined;
    if (saleCell && salePrice === undefined) {
      errors.push({
        row: record.row,
        field: "Sale price",
        message: `Enter a non-negative sale price with at most ${digits} decimal places.`,
      });
    }
    if (
      salePrice !== undefined &&
      regularPriceCents !== undefined &&
      salePrice >= regularPriceCents
    ) {
      errors.push({
        row: record.row,
        field: "Sale price",
        message: "Sale price must be lower than the regular price.",
      });
    }

    const visibilityText = get("Visibility in catalog").trim();
    const catalogVisibility = isCatalogVisibility(visibilityText) ? visibilityText : undefined;
    if (visibilityText && !catalogVisibility) {
      errors.push({
        row: record.row,
        field: "Visibility in catalog",
        message: "Choose visible, catalog, search, or hidden.",
      });
    }

    const taxStatusText = get("Tax status").trim();
    const taxStatus = isTaxStatus(taxStatusText) ? taxStatusText : undefined;
    if (taxStatusText && !taxStatus) {
      errors.push({
        row: record.row,
        field: "Tax status",
        message: "Choose taxable, shipping, or none.",
      });
    }

    const lowStockText = get("Low stock amount").trim();
    const lowStockAmount = lowStockText ? parseInteger(lowStockText) : undefined;
    if (lowStockText && lowStockAmount === undefined) {
      errors.push({
        row: record.row,
        field: "Low stock amount",
        message: "Enter a non-negative whole-number low-stock amount.",
      });
    }

    const stockText = get("Stock").trim();
    const inventory = stockText ? parseInteger(stockText) : undefined;
    if (stockText && inventory === undefined) {
      errors.push({
        row: record.row,
        field: "Stock",
        message:
          "Enter a non-negative whole-number stock quantity or leave it blank to disable inventory tracking.",
      });
    }
    const stockAvailable = get("In stock?").trim();
    const stockBoolean = stockAvailable ? parseBoolean(stockAvailable) : undefined;
    if (stockAvailable && stockBoolean === undefined) {
      errors.push({ row: record.row, field: "In stock?", message: "Enter 1/true or 0/false." });
    }

    const backordersText = get("Backorders allowed?").trim().toLowerCase();
    const backorders =
      backordersText === "notify"
        ? "notify"
        : ["1", "true", "yes", "allow", "allowed"].includes(backordersText)
          ? "allow"
          : ["", "0", "false", "no", "none"].includes(backordersText)
            ? "no"
            : undefined;
    if (backorders === undefined) {
      errors.push({
        row: record.row,
        field: "Backorders allowed?",
        message: "Choose 0/no, 1/allow, or notify.",
      });
    }

    if (get("Purchase note").length > 2000) {
      errors.push({
        row: record.row,
        field: "Purchase note",
        message: "Purchase notes must be at most 2,000 characters.",
      });
    }
    const customs: Partial<Record<ProductCustomsField, string>> = {};
    for (const [column, field] of Object.entries(productCustomsCsvColumns)) {
      if (values.has(column)) {
        try {
          customs[field] = normalizeProductCustomsField(field, get(column));
        } catch (error) {
          errors.push({
            row: record.row,
            field: column,
            message: error instanceof Error ? error.message : "Invalid customs value.",
          });
        }
      }
    }
    const featuredText = get("Is featured?").trim();
    const featured = featuredText ? parseBoolean(featuredText) : undefined;
    if (featuredText && featured === undefined) {
      errors.push({ row: record.row, field: "Is featured?", message: "Enter 1/true or 0/false." });
    }
    const soldIndividuallyText = get("Sold individually?").trim();
    const soldIndividually = soldIndividuallyText ? parseBoolean(soldIndividuallyText) : undefined;
    if (soldIndividuallyText && soldIndividually === undefined) {
      errors.push({
        row: record.row,
        field: "Sold individually?",
        message: "Enter 1/true or 0/false.",
      });
    }
    const reviewsText = get("Allow customer reviews?").trim();
    const reviewsEnabled = reviewsText ? parseBoolean(reviewsText) : undefined;
    if (reviewsText && reviewsEnabled === undefined) {
      errors.push({
        row: record.row,
        field: "Allow customer reviews?",
        message: "Enter 1/true or 0/false.",
      });
    }

    const categories = values.has("Categories") ? parseCategories(get("Categories")) : undefined;
    if (values.has("Categories") && !categories) {
      errors.push({
        row: record.row,
        field: "Categories",
        message:
          "Categories must use comma-separated names and `>` for hierarchy, with commas in names escaped as `\\,`.",
      });
    }
    const tags = values.has("Tags") ? parseTaxonomyNames(get("Tags")) : undefined;
    if (values.has("Tags") && !tags) {
      errors.push({
        row: record.row,
        field: "Tags",
        message: "Tags must use comma-separated names with commas in names escaped as `\\,`.",
      });
    }

    const saleTimeZone = get("TanCommerce sale time zone").trim();
    if (
      values.has("TanCommerce sale time zone") &&
      !storeTimeZoneSchema.safeParse(saleTimeZone).success
    ) {
      errors.push({
        row: record.row,
        field: "TanCommerce sale time zone",
        message: "Provide a supported store time zone for the sale dates.",
      });
    }
    const startDateText = get("Date sale price starts");
    const endDateText = get("Date sale price ends");
    const saleStartsOn = parseDate(startDateText);
    const saleEndsOn = parseDate(endDateText);
    if (saleStartsOn === undefined) {
      errors.push({
        row: record.row,
        field: "Date sale price starts",
        message: "Only YYYY-MM-DD sale dates are supported.",
      });
    }
    if (saleEndsOn === undefined) {
      errors.push({
        row: record.row,
        field: "Date sale price ends",
        message: "Only YYYY-MM-DD sale dates are supported.",
      });
    }
    if (saleStartsOn && saleEndsOn && saleStartsOn > saleEndsOn) {
      errors.push({
        row: record.row,
        field: "Date sale price ends",
        message: "Sale end date must be on or after the start date.",
      });
    }

    const taxClassText = get("Tax class").trim();
    const taxClass = taxClassText.toLowerCase() === "standard" ? "" : taxClassText;
    if (taxClass && !/^[a-z0-9][a-z0-9_-]*$/.test(taxClass)) {
      errors.push({
        row: record.row,
        field: "Tax class",
        message: "Use the existing lowercase tax-class slug.",
      });
    }

    function linkSkus(field: "Upsells" | "Cross-sells" | "Grouped products") {
      if (!values.has(field)) {
        return undefined;
      }
      const text = get(field).trim();
      if (!text) {
        return [];
      }
      const links = text.split(",").map((value) => value.trim());
      if (
        links.length > 100 ||
        new Set(links).size !== links.length ||
        links.some(
          (value) =>
            !value ||
            value.length > 200 ||
            value === sku ||
            /^id:/i.test(value) ||
            /[\\\r\n]/.test(value),
        )
      ) {
        errors.push({
          row: record.row,
          field,
          message:
            "Use up to 100 distinct linked SKUs without store-local IDs or escape sequences.",
        });
        return undefined;
      }
      return links;
    }
    const images = values.has("Images") ? parseProductMediaCsv(get("Images")) : undefined;
    if (images === null) {
      errors.push({
        row: record.row,
        field: "Images",
        message:
          "Use up to 100 distinct public CMS media paths. Import external images into the host media library first.",
      });
    }
    const groupedProducts = linkSkus("Grouped products");
    if (groupedProducts?.length && !grouped) {
      errors.push({
        row: record.row,
        field: "Grouped products",
        message: "Grouped children require a grouped product.",
      });
    }
    const upsells = linkSkus("Upsells");
    const crossSells = linkSkus("Cross-sells");
    const shippingClass = get("Shipping class").trim();
    const positionText = get("Position").trim();
    const menuOrder = positionText ? parseInteger(positionText) : undefined;
    if (positionText && menuOrder === undefined) {
      errors.push({
        row: record.row,
        field: "Position",
        message: "Enter a non-negative whole-number catalog position.",
      });
    }

    const dimensions: Partial<Record<"length" | "width" | "height", string>> = {};
    for (const [index, cell] of header.cells.entries()) {
      const dimension = parseDimensionHeader(cell);
      if (!dimension) {
        continue;
      }
      const value = (record.cells[index] ?? "").trim();
      const converted = value ? convertDimension(value, dimension.unit, targetDimensionUnit) : "";
      if (converted === undefined) {
        errors.push({
          row: record.row,
          field: cell,
          message:
            "Enter a non-negative decimal dimension with a recognized unit and representable precision.",
        });
      } else {
        dimensions[dimension.axis] = converted;
      }
    }

    const weightText =
      weightColumnIndex >= 0 ? (record.cells[weightColumnIndex]?.trim() ?? "") : "";
    const weight =
      weightText && weightSourceUnit && targetWeightUnit
        ? convertWeight(weightText, weightSourceUnit, targetWeightUnit)
        : weightText
          ? undefined
          : "";
    if (weightText && !weight) {
      errors.push({
        row: record.row,
        field: weightColumn ?? "Weight",
        message: "Enter a non-negative decimal weight with a recognized source and store unit.",
      });
    }

    if (
      sku &&
      name &&
      published !== undefined &&
      regularPriceCents !== undefined &&
      productType &&
      rowCurrency &&
      isCatalogCurrency(rowCurrency) &&
      backorders !== undefined &&
      (!saleCell || salePrice !== undefined) &&
      (!taxStatusText || taxStatus) &&
      (!visibilityText || catalogVisibility) &&
      (!stockText || inventory !== undefined) &&
      (!weightText || weight) &&
      (!positionText || menuOrder !== undefined)
    ) {
      rows.push({
        row: record.row,
        sku,
        productType: productType.type,
        ...(external ? { externalPriceEnabled: hasExternalPrice } : null),
        ...(grouped && groupedProducts !== undefined ? { groupedProducts } : null),
        ...(images ? { images } : null),
        ...(external && values.has("External URL") ? { externalUrl: externalUrl ?? "" } : null),
        ...(external && values.has("Button text") ? { externalButtonText } : null),
        name,
        ...(slug ? { slug } : null),
        mpn: get("MPN"),
        ...(values.has("GTIN, UPC, EAN, or ISBN") ? { gtin } : null),
        published,
        ...customs,
        virtual: productType.virtual,
        currency: rowCurrency,
        regularPriceCents,
        ...(costCents !== undefined ? { costCents } : null),
        salePriceEnabled: Boolean(saleCell),
        salePriceCents: salePrice === undefined ? "" : String(salePrice),
        ...(saleStartsOn ? { saleStartsOn } : null),
        ...(saleEndsOn ? { saleEndsOn } : null),
        ...(saleTimeZone ? { saleTimeZone } : null),
        ...(catalogVisibility ? { catalogVisibility } : null),
        ...(values.has("Description")
          ? { description: decodeWooCsvDescription(get("Description")) }
          : null),
        ...(values.has("Short description")
          ? { shortDescription: decodeWooCsvDescription(get("Short description")) }
          : null),
        ...(values.has("Purchase note")
          ? { purchaseNote: decodeWooCsvDescription(get("Purchase note")) }
          : null),
        ...(featured !== undefined ? { featured } : null),
        ...(taxStatus ? { taxStatus } : null),
        ...(values.has("Tax class") ? { taxClass } : null),
        ...(inventory !== undefined ? { inventory } : null),
        ...(values.has("Stock") ? { trackInventory: Boolean(stockText) } : null),
        ...(stockBoolean !== undefined
          ? { stockStatus: stockBoolean ? ("in_stock" as const) : ("out_of_stock" as const) }
          : null),
        ...(backorders ? { backorders } : null),
        ...(lowStockAmount !== undefined ? { lowStockAmount } : null),
        ...(soldIndividually !== undefined ? { soldIndividually } : null),
        ...(reviewsEnabled !== undefined ? { reviewsEnabled } : null),
        ...(categories ? { categories } : null),
        ...(tags ? { tags } : null),
        ...(upsells ? { upsells } : null),
        ...(crossSells ? { crossSells } : null),
        ...(values.has("Shipping class") ? { shippingClass } : null),
        ...(weightColumnIndex >= 0 ? { weight } : null),
        ...(dimensionAxes.size ? { dimensions } : null),
        ...(menuOrder !== undefined ? { menuOrder } : null),
        ...(customMetaColumns.length > 0
          ? {
              customMeta: Object.fromEntries(
                customMetaColumns.map((column) => [column, values.get(column) ?? ""]),
              ),
            }
          : null),
        present: supplied,
      });
    }
  }

  if (errors.length > 0) {
    return { rows: [], errors };
  }
  return { rows, errors };
}
