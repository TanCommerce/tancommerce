import { wooProductCustoms } from "../../packages/core/src/product-customs.ts";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import {
  decodeWooCsvDescription,
  PRODUCT_CSV_MAX_BYTES,
  PRODUCT_CSV_MAX_ROWS,
} from "../../packages/core/src/product-csv.ts";
import { tokenizeProductCsv } from "../../packages/core/src/product-csv-import.ts";
import { saleMetadataDates } from "../../packages/core/src/sale-pricing.ts";
import { planWooVariableCatalog } from "./migration-variable-catalog.mjs";
import { productMediaMappings } from "./migration-product-media.mjs";

const supportedReferenceVersions = new Set(["11.4.1", "11.4.2"]);
const required = [
  "id",
  "type",
  "sku",
  "name",
  "published",
  "parent",
  "mpn",
  "visibility in catalog",
  "description",
  "tax status",
  "tax class",
  "regular price",
  "sale price",
  "stock",
  "in stock?",
  "backorders allowed?",
  "low stock amount",
  "sold individually?",
  "allow customer reviews?",
  "position",
];
const optional = new Set([
  "date sale price starts",
  "date sale price ends",
  "is featured?",
  "short description",
  "purchase note",
  "commodity code (hs code)",
  "country of origin",
  "customs description",
]);
const neutral = new Map([
  ["cost of goods", new Set(["", "0", "0.00"])],
  ["grouped products", new Set([""])],
  ["external url", new Set([""])],
  ["button text", new Set([""])],
  ["download limit", new Set(["", "-1"])],
  ["download expiry days", new Set(["", "-1"])],
]);
const quantityColumns = [
  "minimum_allowed_quantity",
  "maximum_allowed_quantity",
  "group_of_quantity",
  "minmax_cart_exclude",
  "minmax_category_group_of_exclude",
];
const quantityHeaders = new Map(quantityColumns.map((key) => ["meta: " + key, "Meta: " + key]));

function quantityMetadata(data) {
  const fields = {};
  for (const [normalized, column] of quantityHeaders) {
    if (!data.has(normalized)) {
      continue;
    }
    const value = data.get(normalized).trim();
    const numeric = quantityColumns.slice(0, 3).some((key) => column === "Meta: " + key);
    if (
      value &&
      (numeric
        ? !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))
        : !["yes", "no"].includes(value.toLowerCase()))
    ) {
      reject("invalid_quantity_rule");
    }
    fields[column] = value;
  }
  return Object.keys(fields).length ? fields : undefined;
}

const attributeHeader = /^attribute ([1-9]\d*) (name|value\(s\)|visible|global|default)$/;
const normalize = (value) => value.trim().toLowerCase().replaceAll(/\s+/g, " ");
const positive = (value) => /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));
const reject = (reason) => {
  throw new Error(reason);
};

// Convert only whole store-local days. The REST planner verifies the resulting
// local and UTC boundaries against the same time zone, including DST changes.
function saleFields(row, timeZone) {
  const fields = {};
  for (const [column, boundary, localKey, gmtKey] of [
    ["date sale price starts", "start", "date_on_sale_from", "date_on_sale_from_gmt"],
    ["date sale price ends", "end", "date_on_sale_to", "date_on_sale_to_gmt"],
  ]) {
    const value = row.get(column);
    if (!value) {
      continue;
    }
    const suffix = boundary === "start" ? "00:00:00" : "23:59:59";
    const match = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}:\d{2}))?$/.exec(value);
    if (!match || (match[2] && match[2] !== suffix) || typeof timeZone !== "string") {
      reject("scheduled_sale");
    }
    const dates = saleMetadataDates({
      ...(boundary === "start" ? { startsOn: match[1] } : { endsOn: match[1] }),
      timeZone,
    });
    const instant = dates[boundary];
    if (!instant) {
      reject("scheduled_sale");
    }
    fields[localKey] = `${match[1]}T${suffix}`;
    fields[gmtKey] = new Date(instant).toISOString().slice(0, 19);
  }
  return fields;
}

function values(cell) {
  if (!cell) {
    return [];
  }
  const result = [];
  let value = "";
  for (let index = 0; index < cell.length; index++) {
    if (cell[index] === "\\" && cell[index + 1] === ",") {
      value += ",";
      index++;
    } else if (cell[index] === ",") {
      result.push(value.trim());
      value = "";
    } else {
      value += cell[index];
    }
  }
  result.push(value.trim());
  if (result.some((item) => !item) || new Set(result).size !== result.length) {
    reject("attribute_values");
  }
  return result;
}

function nonnegativeCell(value) {
  if (!/^(0|[1-9]\d*)$/.test(value) || !Number.isSafeInteger(Number(value))) {
    reject("invalid_number");
  }
  return Number(value);
}

function booleanCell(value) {
  if (value === "1") {
    return true;
  }
  if (value === "0") {
    return false;
  }
  return reject("invalid_boolean");
}

function customsFields(row) {
  const values = wooProductCustoms({
    customs_commodity_code: row.get("commodity code (hs code)"),
    customs_country_of_origin: row.get("country of origin"),
    customs_description: row.get("customs description"),
  });
  return {
    customs_commodity_code: values.customsCommodityCode,
    customs_country_of_origin: values.customsCountryOfOrigin,
    customs_description: values.customsDescription,
  };
}

function stockFields(row) {
  const stock = row.get("stock");
  const status = new Map([
    ["1", "instock"],
    ["0", "outofstock"],
    ["backorder", "onbackorder"],
  ]).get(row.get("in stock?"));
  const backorders = new Map([
    ["0", "no"],
    ["1", "yes"],
    ["notify", "notify"],
  ]).get(row.get("backorders allowed?"));
  if (
    !status ||
    !backorders ||
    (stock !== "" && stock !== "parent" && !/^(0|[1-9]\d*)$/.test(stock))
  ) {
    reject("stock");
  }
  const quantity = stock === "" || stock === "parent" ? null : Number(stock);
  if (quantity !== null && !Number.isSafeInteger(quantity)) {
    reject("stock");
  }
  return {
    manage_stock: stock === "parent" ? "parent" : stock !== "",
    stock_quantity: quantity,
    stock_status: status,
    backorders,
  };
}

function attributeCells(row, columns) {
  return [...columns.values()].flatMap((fields) => {
    const name = row.get(fields.get("name"));
    const value = row.get(fields.get("value(s)"));
    const visible = row.get(fields.get("visible"));
    const global = row.get(fields.get("global"));
    const defaultValue = fields.has("default") ? row.get(fields.get("default")) : "";
    return name || value || visible || global || defaultValue
      ? [{ name, value, visible, global, defaultValue }]
      : [];
  });
}

function taxonomy(cell, entries, category) {
  if (!cell) {
    return [];
  }
  if (!Array.isArray(entries)) {
    reject("unmapped_taxonomy");
  }
  const seen = new Set();
  return values(cell).map((value) => {
    const matches = entries.filter((entry) =>
      category
        ? Array.isArray(entry.sourcePath) && entry.sourcePath.join(" > ") === value
        : entry.sourceName === value,
    );
    const entry = matches[0];
    if (
      matches.length !== 1 ||
      seen.has(entry.sourceId) ||
      (category &&
        (entry.sourcePath.at(-1) !== entry.sourceName ||
          entry.sourcePath.some((part) => typeof part !== "string" || !part || part.includes(">"))))
    ) {
      reject("unmapped_taxonomy");
    }
    seen.add(entry.sourceId);
    return { id: entry.sourceId, name: entry.sourceName, slug: entry.sourceSlug };
  });
}

/**
 * Convert a complete Woo CSV export to the existing mapped variable import.
 * The manifest supplies identities and variation flags that CSV does not carry.
 */
export function planWooVariableCsv({
  csv,
  mappings,
  options,
  sourceProducts,
  linkedProducts,
  imageMappings,
  categoryMappings,
  tagMappings,
  shippingClassMappings,
}) {
  const media = productMediaMappings({ imageMappings });
  const byUrl = new Map([...media.values()].map((entry) => [entry.sourceUrl, entry]));
  if (byUrl.size !== media.size) {
    reject("ambiguous_image_mapping");
  }
  const csvImages = (cell) =>
    values(cell).map((url) => {
      const entry = byUrl.get(url);
      if (!entry) {
        reject("unmapped_image");
      }
      return { id: entry.sourceId, src: entry.sourceUrl, alt: entry.sourceAlt ?? "" };
    });
  if (
    typeof csv !== "string" ||
    Buffer.byteLength(csv, "utf8") > PRODUCT_CSV_MAX_BYTES ||
    !Array.isArray(sourceProducts) ||
    !Array.isArray(mappings) ||
    !supportedReferenceVersions.has(options?.woocommerceVersion) ||
    options?.currencyDecimals !== 2
  ) {
    reject("invalid_inputs");
  }
  const parsed = tokenizeProductCsv(csv.replace(/^\uFEFF/, ""));
  if (parsed.issue) {
    reject("invalid_csv");
  }
  const [header, ...records] = parsed.records;
  if (!header || !records.length || records.length > PRODUCT_CSV_MAX_ROWS) {
    reject("invalid_csv");
  }
  const headers = header.cells.map(normalize);
  if (
    new Set(headers).size !== headers.length ||
    required.some((name) => !headers.includes(name))
  ) {
    reject("invalid_headers");
  }
  const columns = new Map();
  const measurements = new Map();
  const allowedNeutral = new Map(neutral);
  for (const name of headers) {
    const match = attributeHeader.exec(name);
    if (match) {
      const fields = columns.get(Number(match[1])) ?? new Map();
      fields.set(match[2], name);
      columns.set(Number(match[1]), fields);
    } else if (/^(weight|length|width|height) \((kg|g|lbs|oz|cm|mm|in|m|yd)\)$/.test(name)) {
      const [, field, unit] = /^(weight|length|width|height) \((kg|g|lbs|oz|cm|mm|in|m|yd)\)$/.exec(
        name,
      );
      const valid = field === "weight" ? ["kg", "g", "lbs", "oz"] : ["cm", "mm", "in", "m", "yd"];
      if (!valid.includes(unit) || measurements.has(field)) {
        reject("measurement_units");
      }
      measurements.set(field, { name, unit });
    } else if (quantityHeaders.has(name) && options.includeQuantityRules === true) {
      continue;
    } else if (
      name !== "shipping class" &&
      name !== "images" &&
      name !== "categories" &&
      name !== "tags" &&
      name !== "upsells" &&
      name !== "cross-sells" &&
      name !== "gtin, upc, ean, or isbn" &&
      !required.includes(name) &&
      !optional.has(name) &&
      !allowedNeutral.has(name)
    ) {
      reject("unsupported_header");
    }
  }
  const axes = ["length", "width", "height"];
  const dimensionUnits = new Set(
    axes.flatMap((axis) => (measurements.has(axis) ? [measurements.get(axis).unit] : [])),
  );
  if (
    dimensionUnits.size > 1 ||
    (dimensionUnits.size && axes.some((axis) => !measurements.has(axis)))
  ) {
    reject("measurement_units");
  }
  const shippingFields = (row) => {
    if (!row.has("shipping class")) {
      return {};
    }
    const slug = row.get("shipping class");
    if (!slug) {
      return { shipping_class: "", shipping_class_id: 0 };
    }
    const matches = (shippingClassMappings ?? []).filter((entry) => entry.sourceSlug === slug);
    if (matches.length !== 1) {
      reject("unmapped_shipping_class");
    }
    return { shipping_class: slug, shipping_class_id: matches[0].sourceId };
  };
  const measurementFields = (row) => ({
    ...(measurements.has("weight") ? { weight: row.get(measurements.get("weight").name) } : null),
    ...(dimensionUnits.size
      ? {
          dimensions: Object.fromEntries(
            axes.map((axis) => [axis, row.get(measurements.get(axis).name)]),
          ),
        }
      : null),
  });
  if (
    !columns.size ||
    [...columns.values()].some((fields) =>
      ["name", "value(s)", "visible", "global"].some((key) => !fields.has(key)),
    )
  ) {
    reject("attribute_headers");
  }
  const rows = records.map(({ cells, row }) => {
    if (cells.length !== headers.length) {
      reject("row_width");
    }
    const data = new Map(headers.map((name, index) => [name, cells[index]]));
    for (const [name, allowed] of allowedNeutral) {
      if (data.has(name) && !allowed.has(data.get(name))) {
        reject("unsupported_field");
      }
    }
    if (!positive(data.get("id"))) {
      reject("invalid_id");
    }
    return { data, id: Number(data.get("id")), row };
  });
  if (new Set(rows.map(({ id }) => id)).size !== rows.length) {
    reject("duplicate_id");
  }
  const parents = rows.filter(({ data }) => data.get("type") === "variable");
  const variations = rows.filter(
    ({ data }) =>
      data
        .get("type")
        .split(",")
        .map((s) => s.trim())[0] === "variation",
  );
  if (!parents.length || parents.length + variations.length !== rows.length) {
    reject("unsupported_type");
  }
  const byId = new Map(parents.map((parent) => [parent.id, parent]));
  function linkIds(cell) {
    const references = values(cell);
    if (references.length > 100) {
      reject("product_links");
    }
    return references.map((reference) => {
      const idReference = /^id:([1-9]\d*)$/.exec(reference);
      const matches = idReference
        ? rows.filter((row) => row.id === Number(idReference[1]))
        : rows.filter((row) => row.data.get("sku") === reference);
      const external = (linkedProducts ?? []).filter((row) =>
        idReference ? row.id === Number(idReference[1]) : row.sku === reference,
      );
      if (matches.length + external.length !== 1 || (matches.length && !byId.has(matches[0].id))) {
        reject("product_links");
      }
      return matches[0]?.id ?? external[0].id;
    });
  }
  const bySku = new Map();
  for (const parent of parents) {
    const sku = parent.data.get("sku");
    if (sku) {
      if (bySku.has(sku)) {
        reject("duplicate_parent_sku");
      }
      bySku.set(sku, parent);
    }
  }
  const children = new Map(parents.map(({ id }) => [id, []]));
  for (const variation of variations) {
    const reference = variation.data.get("parent");
    const parent = /^id:[1-9]\d*$/.test(reference)
      ? byId.get(Number(reference.slice(3)))
      : bySku.get(reference);
    if (!parent) {
      reject("unresolved_parent");
    }
    children.get(parent.id).push(variation);
  }
  if (sourceProducts.length !== parents.length) {
    reject("source_inventory");
  }
  const products = [];
  const sourceVariations = [];
  for (const parent of parents) {
    const matches = sourceProducts.filter((item) => item.id === parent.id);
    const metadata = matches[0];
    const mapping = mappings.filter((item) => item.sourceProductId === parent.id);
    const family = children.get(parent.id);
    if (
      matches.length !== 1 ||
      mapping.length !== 1 ||
      typeof metadata.slug !== "string" ||
      !Array.isArray(metadata.variationIds) ||
      metadata.variationIds.length !== family.length ||
      new Set(metadata.variationIds).size !== family.length ||
      family.some(({ id }) => !metadata.variationIds.includes(id))
    ) {
      reject("source_inventory");
    }
    const row = parent.data;
    const status = new Map([
      ["1", "publish"],
      ["-1", "draft"],
    ]).get(row.get("published"));
    if (!status || row.get("parent")) {
      reject("parent_status");
    }
    if (row.get("gtin, upc, ean, or isbn")) {
      reject("unsupported_parent_gtin");
    }
    if (["date sale price starts", "date sale price ends"].some((name) => row.get(name))) {
      reject("scheduled_sale");
    }
    const attributes = attributeCells(row, columns).map((attribute) => {
      const bindings = mapping[0].attributes.filter(
        (binding) => binding.sourceName === attribute.name,
      );
      const binding = bindings[0];
      if (
        bindings.length !== 1 ||
        typeof binding.variation !== "boolean" ||
        typeof binding.sourceGlobal !== "boolean" ||
        !["0", "1"].includes(attribute.visible) ||
        !["0", "1"].includes(attribute.global) ||
        binding.sourceGlobal !== (attribute.global === "1")
      ) {
        reject("attribute_mapping");
      }
      return {
        id: binding.sourceAttributeId,
        name: attribute.name,
        visible: attribute.visible === "1",
        variation: binding.variation,
        global: binding.sourceGlobal,
        options: values(attribute.value),
        defaultValue: attribute.defaultValue,
      };
    });
    const parentStock = stockFields(row);
    if (parentStock.manage_stock === "parent") {
      reject("stock");
    }
    const common = {
      ...measurementFields(row),
      ...shippingFields(row),
      ...(row.has("images") ? { images: csvImages(row.get("images")) } : null),
      ...(row.has("categories")
        ? { categories: taxonomy(row.get("categories"), categoryMappings, true) }
        : null),
      ...(row.has("tags") ? { tags: taxonomy(row.get("tags"), tagMappings, false) } : null),
      ...(row.has("upsells") ? { upsell_ids: linkIds(row.get("upsells")) } : null),
      ...(row.has("cross-sells") ? { cross_sell_ids: linkIds(row.get("cross-sells")) } : null),
      id: parent.id,
      type: "variable",
      sku: row.get("sku"),
      name: row.get("name"),
      slug: metadata.slug,
      status,
      regular_price: row.get("regular price"),
      sale_price: row.get("sale price"),
      mpn: row.get("mpn"),
      catalog_visibility: row.get("visibility in catalog"),
      description: decodeWooCsvDescription(row.get("description")),
      short_description: decodeWooCsvDescription(row.get("short description") ?? ""),
      purchase_note: decodeWooCsvDescription(row.get("purchase note") ?? ""),
      ...customsFields(row),
      featured: row.get("is featured?") ? booleanCell(row.get("is featured?")) : false,
      tax_status: row.get("tax status"),
      tax_class: row.get("tax class"),
      ...parentStock,
      low_stock_amount: row.get("low stock amount")
        ? nonnegativeCell(row.get("low stock amount"))
        : null,
      virtual: false,
      downloadable: false,
      sold_individually: booleanCell(row.get("sold individually?")),
      reviews_allowed: booleanCell(row.get("allow customer reviews?")),
      menu_order: nonnegativeCell(row.get("position")),
      attributes: attributes.map(({ defaultValue, global, ...attribute }) => attribute),
      default_attributes: attributes
        .filter(({ defaultValue }) => defaultValue)
        .map((attribute) => ({
          id: attribute.id,
          name: attribute.name,
          option: attribute.defaultValue,
        })),
      variations: family.map(({ id }) => id),
    };
    products.push(common);
    for (const child of family) {
      const data = child.data;
      const types = data
        .get("type")
        .split(",")
        .map((s) => s.trim());
      if (types.length > 2 || (types.length === 2 && types[1] !== "virtual")) {
        reject("unsupported_type");
      }
      if (
        data.get("description") ||
        data.get("upsells") ||
        data.get("cross-sells") ||
        data.get("short description") ||
        data.get("categories") ||
        data.get("tags") ||
        !["", "0"].includes(data.get("is featured?") ?? "") ||
        !["", "visible"].includes(data.get("visibility in catalog")) ||
        !["", "0"].includes(data.get("sold individually?")) ||
        !["", "0"].includes(data.get("allow customer reviews?")) ||
        !["", row.get("tax status")].includes(data.get("tax status"))
      ) {
        reject("unsupported_variation_field");
      }
      const selected = attributeCells(data, columns);
      const selections = selected.map((attribute) => {
        const matches = attributes.filter((item) => item.name === attribute.name && item.variation);
        if (
          matches.length !== 1 ||
          attribute.defaultValue ||
          (attribute.visible && attribute.visible !== "0" && attribute.visible !== "1") ||
          (attribute.global && attribute.global !== (matches[0].global ? "1" : "0"))
        ) {
          reject("variation_attribute");
        }
        const choices = values(attribute.value);
        if (choices.length > 1) {
          reject("variation_attribute");
        }
        return { id: matches[0].id, name: attribute.name, option: choices[0] ?? "" };
      });
      const generatedName = [
        row.get("name"),
        selections
          .map(({ option }) => option)
          .filter(Boolean)
          .join(", "),
      ]
        .filter(Boolean)
        .join(" - ");
      if (data.get("name") && ![row.get("name"), generatedName].includes(data.get("name"))) {
        reject("variation_name");
      }
      const stock = stockFields(data);
      if (
        stock.manage_stock === "parent" ||
        (parentStock.manage_stock === true && data.get("stock") === "")
      ) {
        if (parentStock.manage_stock !== true) {
          reject("stock");
        }
        stock.manage_stock = "parent";
        stock.stock_quantity = parentStock.stock_quantity;
        stock.stock_status = parentStock.stock_status;
        stock.backorders = parentStock.backorders;
      }
      const images = data.has("images") ? csvImages(data.get("images")) : undefined;
      if (images && images.length > 1) {
        reject("variation_image");
      }
      sourceVariations.push({
        parentId: parent.id,
        data: {
          ...measurementFields(data),
          ...shippingFields(data),
          id: child.id,
          ...(images ? { image: images[0] ?? null } : null),
          sku: data.get("sku"),
          mpn: data.get("mpn"),
          purchase_note: decodeWooCsvDescription(data.get("purchase note") ?? ""),
          global_unique_id: data.get("gtin, upc, ean, or isbn") ?? "",
          ...customsFields(data),
          status: new Map([
            ["1", "publish"],
            ["0", "private"],
          ]).get(data.get("published")),
          regular_price: data.get("regular price"),
          sale_price: data.get("sale price"),
          ...saleFields(data, options.timeZone),
          ...stock,
          low_stock_amount: data.get("low stock amount")
            ? nonnegativeCell(data.get("low stock amount"))
            : null,
          virtual: types.includes("virtual"),
          downloadable: false,
          menu_order: nonnegativeCell(data.get("position")),
          tax_class: data.get("tax class"),
          attributes: selections,
        },
      });
    }
  }
  const plan = planWooVariableCatalog(
    {
      woocommerceVersion: options.woocommerceVersion,
      currencyDecimals: { [options.currency]: options.currencyDecimals },
      ...(measurements.has("weight") ? { weightUnit: measurements.get("weight").unit } : null),
      ...(dimensionUnits.size ? { dimensionUnit: [...dimensionUnits][0] } : null),
      imageMappings,
      linkedProducts,
      categoryMappings,
      tagMappings,
      shippingClassMappings,
      products,
      variations: sourceVariations,
    },
    mappings,
    options,
  );
  if (plan.request && options.includeQuantityRules === true) {
    for (const product of plan.request.products) {
      const parent = byId.get(product.sourceId);
      const parentFields = parent && quantityMetadata(parent.data);
      if (parentFields) {
        product.csvMeta = parentFields;
      }
      for (const variant of product.variants) {
        const source = variations.find(({ id }) => id === variant.sourceId);
        const fields = source && quantityMetadata(source.data);
        if (fields) {
          variant.csvMeta = fields;
        }
      }
    }
  }
  return plan;
}

async function main() {
  const [manifest, ...extra] = process.argv.slice(2);
  if (!manifest || extra.length) {
    reject("arguments");
  }
  const input = JSON.parse(await readFile(manifest, "utf8"));
  const csv = await readFile(new URL(input.csvPath, pathToFileURL(manifest)), "utf8");
  const plan = planWooVariableCsv({ ...input, csv });
  process.stdout.write(JSON.stringify(plan, null, 2) + "\n");
  if (!plan.request) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    process.stderr.write("Unable to validate variable CSV inputs.\n");
    process.exitCode = 2;
  });
}
