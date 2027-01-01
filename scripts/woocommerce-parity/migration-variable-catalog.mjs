import { wooProductCustoms } from "../../packages/core/src/product-customs.ts";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { minorUnits } from "./migration-preview.mjs";
import { planWooProductCsv } from "./migration-product-csv.mjs";
import {
  variableMeasurementColumns,
  variableMeasurements,
} from "./migration-variable-measurements.mjs";
import { variableShippingClass } from "./migration-variable-shipping.mjs";
import { productMediaCells, productMediaMappings } from "./migration-product-media.mjs";
import { variableTaxonomyBindings } from "./migration-variable-taxonomy.mjs";

const supportedReferenceVersions = new Set(["11.4.1", "11.4.2"]);
const positiveId = (value) => Number.isSafeInteger(value) && value > 0;
const targetId = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(value);
const meaningful = (value) => {
  if (value === null || value === undefined || value === "" || value === false || value === 0) {
    return false;
  }
  if (Array.isArray(value)) {
    return value.length > 0;
  }
  if (typeof value === "object") {
    return Object.values(value).some(meaningful);
  }
  return true;
};

const variationFields = new Set([
  "id",
  "sku",
  "mpn",
  "global_unique_id",
  "purchase_note",
  "customs_commodity_code",
  "customs_country_of_origin",
  "customs_description",
  "status",
  "attributes",
  "regular_price",
  "sale_price",
  "manage_stock",
  "stock_quantity",
  "stock_status",
  "backorders",
  "low_stock_amount",
  "virtual",
  "menu_order",
  "tax_class",
  "downloadable",
  "date_on_sale_from",
  "date_on_sale_to",
  "date_on_sale_from_gmt",
  "date_on_sale_to_gmt",
  "date_created",
  "date_created_gmt",
  "date_modified",
  "date_modified_gmt",
  "price",
  "price_html",
  "on_sale",
  "purchasable",
  "backorders_allowed",
  "backordered",
  "_links",
  "parent_id",
]);

function reject(code) {
  throw new Error(code);
}

function attributesFor(product, mapping) {
  if (
    !Array.isArray(product.attributes) ||
    !product.attributes.length ||
    !Array.isArray(mapping?.attributes) ||
    mapping.attributes.length !== product.attributes.length
  ) {
    reject("attribute_mapping");
  }
  const attributes = new Map();
  const targetAttributes = new Set();
  const targetTerms = new Set();
  for (const attribute of product.attributes) {
    if (
      !Number.isSafeInteger(attribute?.id) ||
      attribute.id < 0 ||
      typeof attribute.name !== "string" ||
      !attribute.name ||
      typeof attribute.variation !== "boolean" ||
      attribute.visible !== true ||
      !Array.isArray(attribute.options) ||
      !attribute.options.length ||
      new Set(attribute.options).size !== attribute.options.length ||
      attribute.options.some((option) => typeof option !== "string" || !option)
    ) {
      reject("unsupported_attribute");
    }
    const key = JSON.stringify([attribute.id, attribute.name]);
    const matches = mapping.attributes.filter(
      (row) => row.sourceAttributeId === attribute.id && row.sourceName === attribute.name,
    );
    const binding = matches[0];
    if (
      attributes.has(key) ||
      matches.length !== 1 ||
      !targetId(binding.targetAttributeId) ||
      targetAttributes.has(binding.targetAttributeId) ||
      !Array.isArray(binding.terms) ||
      binding.terms.length !== attribute.options.length
    ) {
      reject("attribute_mapping");
    }
    const terms = new Map();
    for (const option of attribute.options) {
      const matches = binding.terms.filter((term) => term.option === option);
      const termId = matches[0]?.targetTermId;
      if (matches.length !== 1 || !targetId(termId) || targetTerms.has(termId)) {
        reject("term_mapping");
      }
      terms.set(option, termId);
      targetTerms.add(termId);
    }
    attributes.set(key, { id: binding.targetAttributeId, terms, variation: attribute.variation });
    targetAttributes.add(binding.targetAttributeId);
  }
  if (![...attributes.values()].some((attribute) => attribute.variation)) {
    reject("unsupported_attribute");
  }
  return attributes;
}

function defaultTermsFor(product, attributes) {
  if (
    !Array.isArray(product.default_attributes) ||
    product.default_attributes.length > attributes.size
  ) {
    reject("default_attributes");
  }
  const seen = new Set();
  const terms = [];
  for (const selection of product.default_attributes) {
    const key = JSON.stringify([selection?.id, selection?.name]);
    const attribute = attributes.get(key);
    if (!attribute?.variation || seen.has(key) || typeof selection.option !== "string") {
      reject("default_attributes");
    }
    seen.add(key);
    if (selection.option !== "") {
      const term = attribute.terms.get(selection.option);
      if (!term) {
        reject("default_attributes");
      }
      terms.push(term);
    }
  }
  return terms.sort((left, right) => left.localeCompare(right));
}

// Woo's date-only editor uses local midnight and the last second of the end day.
// Require matching GMT values so a different timezone or partial day cannot drift.
const absent = (value) => value === null || value === undefined || value === "";

function saleDate(local, gmt, boundary, timeZone) {
  if (absent(local) && absent(gmt)) {
    return undefined;
  }
  if (
    typeof local !== "string" ||
    typeof gmt !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(local) ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(gmt) ||
    !local.endsWith(boundary === "start" ? "T00:00:00" : "T23:59:59") ||
    typeof timeZone !== "string"
  ) {
    reject("scheduled_sale");
  }
  const instant = Date.parse(gmt + "Z");
  if (!Number.isFinite(instant) || new Date(instant).toISOString().slice(0, 19) !== gmt) {
    reject("scheduled_sale");
  }
  let formatter;
  try {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
  } catch {
    reject("scheduled_sale");
  }
  const localAt = (value) => {
    const parts = Object.fromEntries(
      formatter.formatToParts(value).map(({ type, value }) => [type, value]),
    );
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
  };
  const adjacent = localAt(instant + (boundary === "start" ? -1000 : 1000));
  if (localAt(instant) !== local || adjacent.slice(0, 10) === local.slice(0, 10)) {
    reject("scheduled_sale");
  }
  return local.slice(0, 10);
}

function planVariation(
  row,
  attributes,
  parent,
  currency,
  timeZone,
  mediaMappings,
  source,
  measurementColumns,
  hasShippingClass,
) {
  const variation = row?.data;
  const shared = variation?.manage_stock === "parent";
  if (
    !positiveId(variation?.id) ||
    !["publish", "private"].includes(variation.status) ||
    typeof variation.sku !== "string" ||
    !variation.sku.trim() ||
    variation.sku !== variation.sku.trim() ||
    (variation.mpn !== undefined &&
      (typeof variation.mpn !== "string" ||
        variation.mpn.length > 200 ||
        variation.mpn !== variation.mpn.trim())) ||
    (variation.purchase_note !== undefined &&
      (typeof variation.purchase_note !== "string" || variation.purchase_note.length > 2000)) ||
    (variation.global_unique_id !== undefined &&
      (typeof variation.global_unique_id !== "string" ||
        (variation.global_unique_id !== "" &&
          !/^(?:\d{8}|\d{12}|\d{13}|\d{14})$/.test(variation.global_unique_id)))) ||
    !Array.isArray(variation.attributes) ||
    variation.attributes.length !== attributes.size ||
    (shared ? parent.manage_stock !== true : typeof variation.manage_stock !== "boolean") ||
    (parent.manage_stock === true && variation.manage_stock === false) ||
    typeof variation.virtual !== "boolean" ||
    variation.downloadable !== false ||
    !Number.isSafeInteger(variation.menu_order) ||
    variation.menu_order < 0 ||
    !["no", "notify", "yes"].includes(variation.backorders) ||
    (variation.low_stock_amount !== null &&
      variation.low_stock_amount !== undefined &&
      (!Number.isSafeInteger(variation.low_stock_amount) || variation.low_stock_amount < 0)) ||
    !["instock", "outofstock", "onbackorder"].includes(variation.stock_status) ||
    (shared &&
      (variation.stock_quantity !== parent.stock_quantity ||
        variation.backorders !== parent.backorders ||
        variation.stock_status !== parent.stock_status)) ||
    (variation.manage_stock === true &&
      (!Number.isSafeInteger(variation.stock_quantity) || variation.stock_quantity < 0)) ||
    (variation.manage_stock === false &&
      ((variation.stock_quantity !== null && variation.stock_quantity !== undefined) ||
        variation.backorders !== "no")) ||
    (variation.tax_class !== "parent" && variation.tax_class !== parent.tax_class)
  ) {
    reject("unsupported_variation");
  }
  let images;
  if (Object.hasOwn(variation, "image")) {
    const image = variation.image;
    if (image === null || (image && image.id === 0 && !image.src)) {
      images = [];
    } else {
      images = productMediaCells([image], mediaMappings);
      if (!images) {
        reject("variation_image");
      }
    }
  }
  for (const [key, value] of Object.entries(variation)) {
    if (["image", "weight", "dimensions", "shipping_class", "shipping_class_id"].includes(key)) {
      continue;
    } else if (!variationFields.has(key) && meaningful(value)) {
      reject("unsupported_variation_field");
    }
  }
  const priceCents = minorUnits(variation.regular_price, 2);
  const salePriceCents = variation.sale_price === "" ? null : minorUnits(variation.sale_price, 2);
  if (
    priceCents === null ||
    (variation.sale_price !== "" && salePriceCents === null) ||
    (salePriceCents !== null && salePriceCents >= priceCents)
  ) {
    reject("invalid_price");
  }
  const saleStartsOn = saleDate(
    variation.date_on_sale_from,
    variation.date_on_sale_from_gmt,
    "start",
    timeZone,
  );
  const saleEndsOn = saleDate(
    variation.date_on_sale_to,
    variation.date_on_sale_to_gmt,
    "end",
    timeZone,
  );
  if (
    ((saleStartsOn || saleEndsOn) && salePriceCents === null) ||
    (saleStartsOn && saleEndsOn && saleStartsOn > saleEndsOn)
  ) {
    reject("scheduled_sale");
  }
  const termIds = [];
  const anyAttributeIds = [];
  const seen = new Set();
  for (const selection of variation.attributes) {
    const key = JSON.stringify([selection?.id, selection?.name]);
    const attribute = attributes.get(key);
    if (!attribute?.variation || seen.has(key) || typeof selection.option !== "string") {
      reject("variation_attribute");
    }
    seen.add(key);
    if (selection.option === "") {
      anyAttributeIds.push(attribute.id);
    } else {
      const term = attribute.terms.get(selection.option);
      if (!term) {
        reject("variation_attribute");
      }
      termIds.push(term);
    }
  }
  return {
    ...wooProductCustoms(variation),
    ...(hasShippingClass
      ? { shippingClass: variableShippingClass(variation, source, true) }
      : null),
    ...(images ? { images } : null),
    ...(measurementColumns.length
      ? { measurements: variableMeasurements(variation, source, measurementColumns) }
      : null),
    sourceId: variation.id,
    sku: variation.sku,
    ...(variation.mpn ? { mpn: variation.mpn } : null),
    ...(variation.purchase_note ? { purchaseNote: variation.purchase_note } : null),
    ...(variation.global_unique_id ? { gtin: variation.global_unique_id } : null),
    termIds: termIds.sort((left, right) => left.localeCompare(right)),
    anyAttributeIds: anyAttributeIds.sort((left, right) => left.localeCompare(right)),
    menuOrder: variation.menu_order,
    published: variation.status === "publish",
    active: variation.status === "publish",
    currency,
    priceCents,
    salePriceCents,
    ...(saleStartsOn ? { saleStartsOn } : null),
    ...(saleEndsOn ? { saleEndsOn } : null),
    trackInventory: variation.manage_stock === true,
    ...(shared ? { stockSource: "product" } : null),
    inventory: variation.manage_stock === true ? variation.stock_quantity : 0,
    stockStatus: { instock: "in_stock", outofstock: "out_of_stock", onbackorder: "on_backorder" }[
      variation.stock_status
    ],
    backorders: shared ? "no" : { no: "no", notify: "notify", yes: "allow" }[variation.backorders],
    ...(variation.low_stock_amount !== null && variation.low_stock_amount !== undefined
      ? { lowStockAmount: variation.low_stock_amount }
      : null),
    virtual: variation.virtual,
  };
}

/** Map a bounded Woo variable catalog into the native staff import contract. */
export function planWooVariableCatalog(source, mappings, options) {
  if (
    !supportedReferenceVersions.has(source?.woocommerceVersion) ||
    !Array.isArray(source.products) ||
    !Array.isArray(source.variations) ||
    !Array.isArray(mappings) ||
    source.products.length > 100 ||
    source.variations.length > 500 ||
    !targetId(options?.sourceKey) ||
    options?.priceBasis !== "exclusive" ||
    source.currencyDecimals?.[options.currency] !== 2
  ) {
    throw new Error("Invalid variable catalog inputs.");
  }
  const mediaMappings = productMediaMappings(source);
  const linkFields = ["upsell_ids", "cross_sell_ids"].filter((field) =>
    source.products.some((product) => Object.hasOwn(product ?? {}, field)),
  );
  const linkedProducts = source.linkedProducts ?? [];
  if (
    !Array.isArray(linkedProducts) ||
    linkedProducts.length > 1000 ||
    linkedProducts.some(
      (row) =>
        !positiveId(row?.id) ||
        row.type !== "simple" ||
        row.status !== "publish" ||
        typeof row.sku !== "string" ||
        !row.sku ||
        row.sku !== row.sku.trim() ||
        row.sku.length > 200 ||
        !targetId(row.targetProductId),
    ) ||
    new Set(linkedProducts.map((row) => row.id)).size !== linkedProducts.length ||
    new Set(linkedProducts.map((row) => row.sku)).size !== linkedProducts.length ||
    new Set(linkedProducts.map((row) => row.targetProductId)).size !== linkedProducts.length
  ) {
    throw new Error("Invalid reviewed simple product mappings.");
  }
  const sourceIds = new Set(source.products.map((product) => product?.id));
  const variationIds = new Set(source.variations.map((row) => row?.data?.id));
  if (linkedProducts.some((row) => sourceIds.has(row.id) || variationIds.has(row.id))) {
    throw new Error("Duplicate reviewed source identity.");
  }
  for (const row of linkedProducts) {
    sourceIds.add(row.id);
  }
  const taxonomyFields = ["categories", "tags"].filter((field) =>
    source.products.some((product) => Object.hasOwn(product ?? {}, field)),
  );
  const measurementColumns = variableMeasurementColumns(source);
  const hasShippingClass = [...source.products, ...source.variations.map((row) => row.data)].some(
    (row) =>
      Object.hasOwn(row ?? {}, "shipping_class") || Object.hasOwn(row ?? {}, "shipping_class_id"),
  );
  const products = [];
  const diagnostics = [];
  const seenProducts = new Set();
  const seenVariations = new Set();
  const seenSkus = new Set();
  const seenGtins = new Set();
  const seenSlugs = new Set();
  for (const product of source.products) {
    const sourceId = positiveId(product?.id) ? product.id : null;
    try {
      if (
        sourceId === null ||
        seenProducts.has(sourceId) ||
        product.type !== "variable" ||
        !["publish", "draft"].includes(product.status) ||
        typeof product.manage_stock !== "boolean" ||
        product.virtual !== false ||
        product.downloadable !== false ||
        typeof product.sku !== "string" ||
        product.sku !== product.sku.trim() ||
        product.sku.length > 200 ||
        product.regular_price !== "" ||
        product.sale_price !== "" ||
        !["instock", "outofstock", "onbackorder"].includes(product.stock_status) ||
        typeof product.slug !== "string" ||
        !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(product.slug) ||
        (product.manage_stock
          ? !Number.isSafeInteger(product.stock_quantity) || product.stock_quantity < 0
          : product.stock_quantity !== null && product.stock_quantity !== undefined) ||
        (product.low_stock_amount !== null &&
          product.low_stock_amount !== undefined &&
          (!Number.isSafeInteger(product.low_stock_amount) || product.low_stock_amount < 0)) ||
        (product.manage_stock
          ? !["no", "notify", "yes"].includes(product.backorders)
          : product.backorders !== undefined && product.backorders !== "no") ||
        !Array.isArray(product.variations) ||
        !product.variations.length ||
        new Set(product.variations).size !== product.variations.length ||
        !Array.isArray(product.default_attributes)
      ) {
        reject("unsupported_product");
      }
      seenProducts.add(sourceId);
      const matches = mappings.filter((row) => row.sourceProductId === sourceId);
      if (matches.length !== 1) {
        reject("product_mapping");
      }
      const attributes = attributesFor(product, matches[0]);
      const variationAttributes = new Map(
        [...attributes].filter(([, attribute]) => attribute.variation),
      );
      const descriptiveAttributes = [...attributes.values()].filter(
        (attribute) => !attribute.variation,
      );
      const defaultTermIds = defaultTermsFor(product, variationAttributes);
      // Reuse the simple-product validator for shared parent fields. Variable
      // pricing and stock belong to its variations.
      const parent = { ...product };
      delete parent.attributes;
      delete parent.variations;
      delete parent.default_attributes;
      const links = {};
      for (const field of linkFields) {
        const ids = product[field];
        if (
          !Array.isArray(ids) ||
          ids.length > 100 ||
          new Set(ids).size !== ids.length ||
          ids.some((id) => !positiveId(id) || id === sourceId || !sourceIds.has(id))
        ) {
          reject("invalid_product_links");
        }
        links[field === "upsell_ids" ? "upsellSourceIds" : "crossSellSourceIds"] = ids;
        delete parent[field];
      }
      Object.assign(parent, {
        type: "simple",
        sku: `VARIABLE-${sourceId}`,
        regular_price: "0",
        sale_price: "",
        manage_stock: false,
        stock_quantity: null,
        stock_status: "instock",
        backorders: "no",
        low_stock_amount: null,
      });
      if (taxonomyFields.some((field) => !Object.hasOwn(product, field))) {
        reject("incomplete_taxonomy");
      }
      const categories = variableTaxonomyBindings(source, product, "category");
      const tags = variableTaxonomyBindings(source, product, "tag");
      const parentPlan = planWooProductCsv(
        { ...source, linkedProducts: [], products: [parent] },
        options,
      );
      if (!parentPlan.csv) {
        reject("unsupported_product_fields");
      }
      if (seenSlugs.has(product.slug)) {
        reject("duplicate_slug");
      }
      seenSlugs.add(product.slug);
      if (product.sku) {
        if (seenSkus.has(product.sku)) {
          reject("duplicate_sku");
        }
        seenSkus.add(product.sku);
      }
      const rows = source.variations.filter((row) => row.parentId === sourceId);
      if (
        rows.length !== product.variations.length ||
        rows.some((row) => !product.variations.includes(row.data?.id))
      ) {
        reject("variation_references");
      }
      const variants = rows.map((row) => {
        const variant = planVariation(
          row,
          variationAttributes,
          product,
          options.currency,
          options.timeZone,
          mediaMappings,
          source,
          measurementColumns,
          hasShippingClass,
        );
        if (
          seenVariations.has(variant.sourceId) ||
          seenSkus.has(variant.sku) ||
          (variant.gtin && seenGtins.has(variant.gtin))
        ) {
          reject("duplicate_variation");
        }
        seenVariations.add(variant.sourceId);
        seenSkus.add(variant.sku);
        if (variant.gtin) {
          seenGtins.add(variant.gtin);
        }
        return variant;
      });
      const active = variants.filter((variant) => variant.active && variant.published);
      if (product.manage_stock && !variants.some((variant) => variant.stockSource === "product")) {
        reject("unused_shared_stock");
      }
      const stockStatus = active.some((variant) => variant.stockStatus === "in_stock")
        ? "instock"
        : active.some((variant) => variant.stockStatus === "on_backorder")
          ? "onbackorder"
          : "outofstock";
      if (product.stock_status !== stockStatus) {
        reject("parent_stock_status");
      }
      const images = Object.hasOwn(product, "images")
        ? productMediaCells(product.images, mediaMappings)
        : undefined;
      if (images === null) {
        reject("product_image");
      }
      products.push({
        ...links,
        ...(hasShippingClass
          ? { shippingClass: variableShippingClass(product, source, true) }
          : null),
        ...(images ? { images } : null),
        ...(categories ? { categories } : null),
        ...(tags ? { tags } : null),
        ...(measurementColumns.length
          ? { measurements: variableMeasurements(product, source, measurementColumns) }
          : null),
        sourceId,
        title: product.name.trim(),
        slug: product.slug,
        description: product.description,
        purchaseNote: product.purchase_note ?? "",
        ...wooProductCustoms(product),
        shortDescription: product.short_description ?? "",
        featured: product.featured ?? false,
        ...(product.sku ? { sku: product.sku } : null),
        mpn: product.mpn ?? "",
        published: product.status === "publish",
        visibility: product.catalog_visibility,
        taxStatus: product.tax_status,
        taxClass: product.tax_class,
        reviewsEnabled: product.reviews_allowed,
        soldIndividually: product.sold_individually,
        menuOrder: product.menu_order,
        ...(product.low_stock_amount !== null && product.low_stock_amount !== undefined
          ? { lowStockAmount: product.low_stock_amount }
          : null),
        ...(product.manage_stock
          ? {
              sharedStock: {
                quantity: product.stock_quantity,
                backorders: { no: "no", notify: "notify", yes: "allow" }[product.backorders],
              },
            }
          : null),
        termIds: [...variationAttributes.values()]
          .flatMap((attribute) => [...attribute.terms.values()])
          .sort((left, right) => left.localeCompare(right)),
        ...(defaultTermIds.length ? { defaultTermIds } : null),
        attributeBindings: [...variationAttributes.values()].map((attribute) => ({
          attributeId: attribute.id,
          termIds: [...attribute.terms.values()].sort((left, right) => left.localeCompare(right)),
        })),
        ...(descriptiveAttributes.length
          ? {
              descriptiveBindings: descriptiveAttributes.map((attribute) => ({
                attributeId: attribute.id,
                termIds: [...attribute.terms.values()],
              })),
            }
          : null),
        variants,
      });
    } catch (error) {
      diagnostics.push({
        sourceId,
        reason: error instanceof Error ? error.message : "invalid_product",
      });
    }
  }
  if (linkedProducts.some((row) => seenSkus.has(row.sku))) {
    diagnostics.push({ sourceId: null, reason: "duplicate_linked_sku" });
  }
  if (
    seenVariations.size !== source.variations.length ||
    mappings.length !== source.products.length
  ) {
    diagnostics.push({ sourceId: null, reason: "orphan_or_duplicate_mapping" });
  }
  return {
    referenceVersion: source.woocommerceVersion,
    canCutOver: false,
    diagnostics,
    request:
      diagnostics.length || !products.length
        ? null
        : {
            sourceKey: options.sourceKey,
            ...(linkedProducts.length
              ? {
                  linkedProducts: linkedProducts.map((row) => ({
                    sourceId: row.id,
                    productId: row.targetProductId,
                    sku: row.sku,
                  })),
                }
              : null),
            ...(measurementColumns.length
              ? {
                  measurementUnits: {
                    ...(source.weightUnit ? { weight: source.weightUnit } : null),
                    ...(source.dimensionUnit ? { dimension: source.dimensionUnit } : null),
                  },
                }
              : null),
            products,
            ...(products.some((product) =>
              product.variants.some((variant) => variant.saleStartsOn || variant.saleEndsOn),
            )
              ? { saleTimeZone: options.timeZone }
              : null),
            apply: false,
          },
  };
}

async function main() {
  const [path, ...extra] = process.argv.slice(2);
  if (!path || extra.length) {
    throw new Error("Invalid arguments.");
  }
  const { source, mappings, options } = JSON.parse(await readFile(path, "utf8"));
  const plan = planWooVariableCatalog(source, mappings, options);
  process.stdout.write(JSON.stringify(plan, null, 2) + "\n");
  if (!plan.request) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    process.stderr.write("Unable to validate variable catalog inputs.\n");
    process.exitCode = 2;
  });
}
