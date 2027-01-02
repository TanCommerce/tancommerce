import { safeExternalUrl } from "../../packages/core/src/external-product.ts";
import { wooProductCustoms } from "../../packages/core/src/product-customs.ts";
import { encodeWooCsvDescription } from "../../packages/core/src/product-csv.ts";
import { readFile } from "node:fs/promises";
import { productShippingClass, shippingClassMappings } from "./migration-shipping-class.mjs";
import {
  categoryMappings,
  productCategoryCell,
  tagMappings,
} from "./migration-taxonomy-mapping.mjs";
import { pathToFileURL } from "node:url";
import { productMediaCells, productMediaMappings } from "./migration-product-media.mjs";
import { linkedProductSkus } from "./migration-product-links.mjs";
import { productSaleSchedule, saleScheduleFields } from "./migration-sale-schedule.mjs";
import { measurementColumns, productMeasurements } from "./migration-product-measurements.mjs";

const currencies = new Set(["USD", "EUR", "GBP", "NGN", "GHS", "KES", "ZAR"]);
const supportedReferenceVersions = new Set(["11.4.1", "11.4.2"]);
const headers = [
  "Type",
  "SKU",
  "Name",
  "Published",
  "Regular price",
  "Sale price",
  "TanCommerce currency",
  "MPN",
  "GTIN, UPC, EAN, or ISBN",
  "Visibility in catalog",
  "Description",
  "Short description",
  "Purchase note",
  "Is featured?",
  "External URL",
  "Button text",
  "Grouped products",
  "Commodity code (HS code)",
  "Country of origin",
  "Customs description",
  "Tax status",
  "Tax class",
  "Stock",
  "In stock?",
  "Backorders allowed?",
  "Low stock amount",
  "Sold individually?",
  "Allow customer reviews?",
  "Position",
  "TanCommerce slug",
];
const mapped = new Set([
  "id",
  "type",
  "sku",
  "name",
  "slug",
  "status",
  "regular_price",
  "sale_price",
  "mpn",
  "global_unique_id",
  "virtual",
  "catalog_visibility",
  "description",
  "short_description",
  "purchase_note",
  "featured",
  "external_url",
  "button_text",
  "grouped_products",
  "customs_commodity_code",
  "customs_country_of_origin",
  "customs_description",
  "tax_status",
  "tax_class",
  "manage_stock",
  "stock_quantity",
  "stock_status",
  "backorders",
  "low_stock_amount",
  "sold_individually",
  "reviews_allowed",
  "menu_order",
]);
const readOnly = new Set([
  "permalink",
  "price",
  "price_html",
  "on_sale",
  "purchasable",
  "total_sales",
  "average_rating",
  "rating_count",
  "related_ids",
  "backorders_allowed",
  "backordered",
  "has_options",
  "_links",
  "shipping_required",
  "shipping_taxable",
]);

function meaningful(value) {
  if (value === undefined || value === null || value === "") {
    return false;
  }
  if (Array.isArray(value)) {
    return value.length > 0;
  }
  if (typeof value === "object") {
    return Object.values(value).some(meaningful);
  }
  return true;
}

function isWooDefault(key, value, product) {
  return (
    (key === "downloadable" && value === false) ||
    (key === "featured" && value === false) ||
    (key === "parent_id" && value === 0) ||
    (key === "shipping_class_id" && value === 0) ||
    (["download_limit", "download_expiry"].includes(key) &&
      product.downloadable === false &&
      value === -1)
  );
}

function price(value) {
  if (typeof value !== "string" || !/^\d+(?:\.\d{1,2})?$/.test(value)) {
    return null;
  }
  const [whole, fraction = ""] = value.split(".");
  const amount = BigInt(whole + fraction.padEnd(2, "0"));
  return amount <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(amount) : null;
}

function generatedSlug(name) {
  return name
    .normalize("NFKD")
    .replaceAll(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "")
    .slice(0, 96)
    .replaceAll(/-+$/g, "");
}

function csvCell(value) {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/**
 * Convert a bounded subset of Woo REST products to the existing TanCommerce CSV
 * format. No writes occur. A single rejected row prevents exporting a partial file.
 */
export function planWooProductCsv(snapshot, options = {}) {
  const { currency, priceBasis } = options;
  if (
    !supportedReferenceVersions.has(snapshot?.woocommerceVersion) ||
    !Array.isArray(snapshot.products)
  ) {
    throw new Error("Expected a WooCommerce 11.4.1 or 11.4.2 snapshot with a products array.");
  }
  if (!currencies.has(currency) || snapshot.currencyDecimals?.[currency] !== 2) {
    throw new Error("Select a supported currency with two decimal places in the snapshot.");
  }
  if (priceBasis !== "exclusive") {
    throw new Error("Confirm that source prices exclude tax before converting.");
  }
  const products = snapshot.products;
  if (products.length > 5000) {
    return {
      source: products.length,
      planned: 0,
      diagnostics: [{ id: null, errors: ["import_limit_exceeded"] }],
      csv: null,
    };
  }
  const includeSchedule = products.some((product) =>
    saleScheduleFields.some(
      (key) => product?.[key] !== null && product?.[key] !== undefined && product?.[key] !== "",
    ),
  );
  const includeUpsells = products.some((product) => Object.hasOwn(product ?? {}, "upsell_ids"));
  const includeCrossSells = products.some((product) =>
    Object.hasOwn(product ?? {}, "cross_sell_ids"),
  );
  const measurements = measurementColumns(snapshot);
  const includeImages = products.some((product) => Object.hasOwn(product ?? {}, "images"));
  const mediaMappings = productMediaMappings(snapshot);
  const includeShipping = products.some(
    (product) =>
      Object.hasOwn(product ?? {}, "shipping_class") ||
      Object.hasOwn(product ?? {}, "shipping_class_id"),
  );
  const shippingClasses = shippingClassMappings(snapshot);
  const includeCategories = products.some((product) => Object.hasOwn(product ?? {}, "categories"));
  const includeTags = products.some((product) => Object.hasOwn(product ?? {}, "tags"));
  const mappings = categoryMappings(snapshot);
  const tags = tagMappings(snapshot);
  const outputHeaders = [
    ...headers,
    ...(includeCategories ? ["Categories"] : []),
    ...(includeTags ? ["Tags"] : []),
    ...(includeShipping ? ["Shipping class"] : []),
    ...(includeImages ? ["Images"] : []),
    ...(includeUpsells ? ["Upsells"] : []),
    ...(includeCrossSells ? ["Cross-sells"] : []),
    ...(includeSchedule
      ? ["Date sale price starts", "Date sale price ends", "TanCommerce sale time zone"]
      : []),
    ...measurements.map(({ header }) => header),
  ];
  const idCounts = new Map();
  const skuCounts = new Map();
  const slugCounts = new Map();
  const gtinCounts = new Map();
  const productsById = new Map();
  for (const product of products) {
    const id = product?.id;
    const sku = typeof product?.sku === "string" ? product.sku.trim() : "";
    const slug =
      product?.slug ??
      (typeof product?.name === "string" ? generatedSlug(product.name.trim()) : "");
    const gtin = product?.global_unique_id;
    if (typeof gtin === "string" && gtin) {
      gtinCounts.set(gtin, (gtinCounts.get(gtin) ?? 0) + 1);
    }
    if (Number.isSafeInteger(id) && id > 0) {
      productsById.set(id, product);
      idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
    }
    if (sku) {
      skuCounts.set(sku, (skuCounts.get(sku) ?? 0) + 1);
    }
    if (typeof slug === "string" && slug) {
      slugCounts.set(slug, (slugCounts.get(slug) ?? 0) + 1);
    }
  }
  const linkedProducts = snapshot.linkedProducts ?? [];
  if (
    !Array.isArray(linkedProducts) ||
    linkedProducts.length > 1000 ||
    linkedProducts.some(
      (row) =>
        !Number.isSafeInteger(row?.id) ||
        row.id <= 0 ||
        row.type !== "variable" ||
        row.status !== "publish" ||
        typeof row.sku !== "string" ||
        !row.sku ||
        row.sku !== row.sku.trim() ||
        row.sku.length > 200 ||
        idCounts.has(row.id) ||
        skuCounts.has(row.sku),
    ) ||
    new Set(linkedProducts.map((row) => row.id)).size !== linkedProducts.length ||
    new Set(linkedProducts.map((row) => row.sku)).size !== linkedProducts.length
  ) {
    throw new Error("Invalid reviewed variable product mappings.");
  }
  for (const row of linkedProducts) {
    productsById.set(row.id, row);
    idCounts.set(row.id, 1);
    skuCounts.set(row.sku, 1);
  }
  const rows = [];
  const diagnostics = [];
  const records = [];
  for (const product of products) {
    const errors = [];
    const id = Number.isSafeInteger(product?.id) && product.id > 0 ? product.id : null;
    const sku = typeof product?.sku === "string" ? product.sku.trim() : "";
    const name = typeof product?.name === "string" ? product.name.trim() : "";
    const slug = product?.slug ?? generatedSlug(name);
    if (id === null || idCounts.get(id) !== 1) {
      errors.push("invalid_or_duplicate_id");
    }
    if (!sku || skuCounts.get(sku) !== 1) {
      errors.push("missing_or_duplicate_sku");
    }
    if (sku && product.sku !== sku) {
      errors.push("sku_whitespace");
    }
    if (
      !name ||
      typeof slug !== "string" ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) ||
      slug.length > 96 ||
      slugCounts.get(slug) !== 1
    ) {
      errors.push("invalid_or_duplicate_slug");
    }
    const external = product?.type === "external";
    const grouped = product?.type === "grouped";
    if ((!external && !grouped && product?.type !== "simple") || product?.downloadable === true) {
      errors.push("unsupported_type");
    }
    if (!["publish", "draft"].includes(product?.status)) {
      errors.push("unsupported_status");
    }
    if (
      external &&
      ((product?.external_url && !safeExternalUrl(product.external_url)) ||
        (product?.status === "publish" && !safeExternalUrl(product?.external_url)) ||
        typeof (product?.button_text ?? "") !== "string" ||
        (product?.button_text ?? "").length > 200)
    ) {
      errors.push("invalid_external_destination");
    }
    if (
      price(product?.regular_price) === null &&
      !((external || grouped) && product?.regular_price === "")
    ) {
      errors.push("invalid_regular_price");
    }
    const groupedSkus = [];
    if (
      external &&
      (product?.manage_stock || product?.backorders !== "no" || product?.stock_status !== "instock")
    ) {
      errors.push("invalid_external_stock");
    }
    if (grouped) {
      const children = product?.grouped_products ?? [];
      if (
        !Array.isArray(children) ||
        children.length > 100 ||
        new Set(children).size !== children.length
      ) {
        errors.push("invalid_grouped_products");
      } else {
        for (const childId of children) {
          const matches = products.filter((candidate) => candidate?.id === childId);
          const child = matches[0];
          if (
            matches.length !== 1 ||
            childId === id ||
            child?.type !== "simple" ||
            typeof child?.sku !== "string" ||
            !child.sku ||
            child.sku !== child.sku.trim() ||
            /[,\\\r\n]/.test(child.sku) ||
            /^id:/i.test(child.sku) ||
            skuCounts.get(child.sku) !== 1
          ) {
            errors.push("invalid_grouped_products");
          } else {
            groupedSkus.push(child.sku);
          }
        }
      }
      if (product?.regular_price || product?.sale_price || product?.manage_stock) {
        errors.push("invalid_grouped_price_or_stock");
      }
    } else if (Array.isArray(product?.grouped_products) && product.grouped_products.length) {
      errors.push("unexpected_grouped_products");
    }
    const sale = product?.sale_price ?? "";
    if (
      sale !== "" &&
      (price(sale) === null ||
        price(product?.regular_price) === null ||
        price(sale) >= price(product?.regular_price))
    ) {
      errors.push("invalid_sale_price");
    }
    if (!["visible", "catalog", "search", "hidden"].includes(product?.catalog_visibility)) {
      errors.push("invalid_visibility");
    }
    if (
      !["taxable", "shipping", "none"].includes(product?.tax_status) ||
      typeof product?.tax_class !== "string" ||
      (product.tax_class !== "" &&
        (!/^[a-z0-9][a-z0-9_-]*$/.test(product.tax_class) || product.tax_class === "standard"))
    ) {
      errors.push("invalid_tax");
    }
    if (
      !["instock", "outofstock"].includes(product?.stock_status) ||
      typeof product?.manage_stock !== "boolean" ||
      (product.manage_stock &&
        (!Number.isSafeInteger(product.stock_quantity) || product.stock_quantity < 0)) ||
      (!product.manage_stock &&
        product.stock_quantity !== null &&
        product.stock_quantity !== undefined)
    ) {
      errors.push("unsupported_stock");
    }
    if (!["no", "notify", "yes"].includes(product?.backorders)) {
      errors.push("invalid_backorders");
    }
    if (
      product?.low_stock_amount !== null &&
      product?.low_stock_amount !== undefined &&
      (!Number.isSafeInteger(product.low_stock_amount) || product.low_stock_amount < 0)
    ) {
      errors.push("invalid_low_stock");
    }
    if (
      typeof product?.virtual !== "boolean" ||
      typeof product?.sold_individually !== "boolean" ||
      typeof product?.reviews_allowed !== "boolean" ||
      !Number.isSafeInteger(product?.menu_order) ||
      product.menu_order < 0
    ) {
      errors.push("invalid_product_settings");
    }
    const gtin = product?.global_unique_id ?? "";
    if (typeof gtin !== "string" || (gtin && !/^(?:\d{8}|\d{12}|\d{13}|\d{14})$/.test(gtin))) {
      errors.push("invalid_gtin");
    } else if (gtin && gtinCounts.get(gtin) !== 1) {
      errors.push("duplicate_gtin");
    }
    if (
      typeof product?.description !== "string" ||
      typeof (product?.short_description ?? "") !== "string" ||
      typeof (product?.purchase_note ?? "") !== "string" ||
      (product?.purchase_note ?? "").length > 2000 ||
      typeof (product?.featured ?? false) !== "boolean" ||
      typeof (product?.mpn ?? "") !== "string"
    ) {
      errors.push("unsupported_text");
    }
    const images = includeImages ? productMediaCells(product?.images, mediaMappings) : undefined;
    if (images === null) {
      errors.push("invalid_or_unmapped_product_media");
    }
    const upsells = includeUpsells
      ? linkedProductSkus(product?.upsell_ids, product, productsById, idCounts, skuCounts)
      : undefined;
    const crossSells = includeCrossSells
      ? linkedProductSkus(product?.cross_sell_ids, product, productsById, idCounts, skuCounts)
      : undefined;
    if (upsells === null || crossSells === null) {
      errors.push("invalid_product_links");
    }
    const schedule = productSaleSchedule(product, snapshot.storeTimeZone, includeSchedule);
    if (!schedule) {
      errors.push("unsupported_sale_schedule");
    }
    const productMeasures = productMeasurements(product, snapshot, measurements);
    if (!productMeasures) {
      errors.push("invalid_measurements_or_units");
    }
    const shippingClass = includeShipping
      ? productShippingClass(product, shippingClasses)
      : undefined;
    if (includeShipping && shippingClass === null) {
      errors.push("unmapped_or_invalid_shipping_class");
    }
    const categoryCell = includeCategories
      ? productCategoryCell(product?.categories, mappings)
      : undefined;
    if (includeCategories && categoryCell === null) {
      errors.push("unmapped_or_invalid_categories");
    }
    const tagCell = includeTags ? productCategoryCell(product?.tags, tags) : undefined;
    if (includeTags && tagCell === null) {
      errors.push("unmapped_or_invalid_tags");
    }
    for (const [key, value] of Object.entries(product ?? {})) {
      if (
        (includeImages && key === "images") ||
        (includeUpsells && key === "upsell_ids") ||
        (includeCrossSells && key === "cross_sell_ids") ||
        saleScheduleFields.includes(key) ||
        key === "weight" ||
        key === "dimensions" ||
        (includeShipping && ["shipping_class", "shipping_class_id"].includes(key)) ||
        (key === "categories" && includeCategories) ||
        (key === "tags" && includeTags) ||
        mapped.has(key) ||
        readOnly.has(key) ||
        /^date_(created|modified)(?:_gmt)?$/.test(key)
      ) {
        continue;
      }
      if (isWooDefault(key, value, product)) {
        continue;
      }
      if (meaningful(value)) {
        errors.push(`unsupported_field:${key}`);
      }
    }
    let customs;
    try {
      customs = wooProductCustoms(product ?? {});
    } catch {
      errors.push("invalid_customs_fields");
      customs = { customsCommodityCode: "", customsCountryOfOrigin: "", customsDescription: "" };
    }
    const cells = [
      external ? "external" : grouped ? "grouped" : product?.virtual ? "simple, virtual" : "simple",
      sku,
      name,
      product?.status === "publish" ? "1" : "-1",
      product?.regular_price ?? "",
      sale,
      currency,
      product?.mpn ?? "",
      gtin,
      product?.catalog_visibility ?? "",
      encodeWooCsvDescription(product?.description ?? ""),
      encodeWooCsvDescription(product?.short_description ?? ""),
      encodeWooCsvDescription(product?.purchase_note ?? ""),
      product?.featured ? "1" : "0",
      external ? (product?.external_url ?? "") : "",
      external ? (product?.button_text ?? "") : "",
      groupedSkus.join(", "),
      customs.customsCommodityCode,
      customs.customsCountryOfOrigin,
      customs.customsDescription,
      product?.tax_status ?? "",
      product?.tax_class ?? "",
      product?.manage_stock ? product.stock_quantity : "",
      product?.stock_status === "instock" ? "1" : "0",
      product?.backorders ?? "",
      product?.low_stock_amount ?? "",
      product?.sold_individually ? "1" : "0",
      product?.reviews_allowed ? "1" : "0",
      product?.menu_order ?? "",
      slug,
    ];
    if (includeCategories) {
      cells.push(categoryCell ?? "");
    }
    if (includeTags) {
      cells.push(tagCell ?? "");
    }
    if (includeShipping) {
      cells.push(shippingClass ?? "");
    }
    if (includeImages) {
      cells.push((images ?? []).join(", "));
    }
    if (includeUpsells) {
      cells.push((upsells ?? []).join(", "));
    }
    if (includeCrossSells) {
      cells.push((crossSells ?? []).join(", "));
    }
    if (includeSchedule) {
      cells.push(schedule?.start ?? "", schedule?.end ?? "", snapshot.storeTimeZone ?? "");
    }
    for (const { field } of measurements) {
      cells.push(productMeasures?.[field] ?? "");
    }
    if (cells.some((cell) => /^[\s]*[=+\-@]/.test(String(cell)) && !/^-\d+$/.test(String(cell)))) {
      errors.push("spreadsheet_formula");
    }
    if (errors.length) {
      diagnostics.push({ id, errors: [...new Set(errors)] });
    } else {
      records.push(cells);
      rows.push(id);
    }
  }
  const csv =
    diagnostics.length || products.length === 0
      ? null
      : [outputHeaders, ...records].map((row) => row.map(csvCell).join(",")).join("\n") + "\n";
  // Match the existing importer's limits before producing an apparently usable file.
  if (csv && (records.length > 5000 || Buffer.byteLength(csv, "utf8") > 1_048_576)) {
    return {
      source: products.length,
      planned: 0,
      diagnostics: [{ id: null, errors: ["import_limit_exceeded"] }],
      csv: null,
    };
  }
  return { source: products.length, planned: rows.length, diagnostics, csv };
}

async function main() {
  const args = process.argv.slice(2);
  const currencyIndex = args.indexOf("--currency");
  const currency = currencyIndex >= 0 ? args[currencyIndex + 1] : undefined;
  const rest = args.filter(
    (arg, index) =>
      index !== currencyIndex &&
      index !== currencyIndex + 1 &&
      arg !== "--prices-exclude-tax" &&
      arg !== "--csv",
  );
  if (currencyIndex < 0 || rest.length > 1 || rest.some((arg) => arg.startsWith("--"))) {
    throw new Error(
      "Usage: migration-product-csv.mjs --currency CODE --prices-exclude-tax [--csv] [snapshot.json]",
    );
  }
  const input = rest[0]
    ? await readFile(rest[0], "utf8")
    : await new Promise((resolve, reject) => {
        let data = "";
        process.stdin.setEncoding("utf8");
        process.stdin.on("data", (chunk) => {
          data += chunk;
        });
        process.stdin.on("end", () => resolve(data));
        process.stdin.on("error", reject);
      });
  const report = planWooProductCsv(JSON.parse(input), {
    currency,
    priceBasis: args.includes("--prices-exclude-tax") ? "exclusive" : undefined,
  });
  if (args.includes("--csv") && report.csv) {
    process.stdout.write(report.csv);
  } else {
    const { csv, ...summary } = report;
    process.stdout.write(JSON.stringify({ ...summary, canExport: csv !== null }, null, 2) + "\n");
  }
  if (!report.csv) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    process.stderr.write(
      "Unable to validate the snapshot or options. Supply a 11.4.1 snapshot, --currency and --prices-exclude-tax.\n",
    );
    process.exitCode = 2;
  });
}
