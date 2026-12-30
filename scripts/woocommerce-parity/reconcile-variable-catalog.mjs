import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";
import {
  variableCatalogImportedId,
  variableCatalogProductDocument,
  variableCatalogVariantDocument,
} from "../../packages/core/src/variable-catalog-import-ops.ts";
import { planWooVariableCatalog } from "./migration-variable-catalog.mjs";
import { productMediaPaths } from "../../packages/core/src/product-media.ts";
import { normalizeProductMeasurements } from "../../packages/core/src/product-measurements.ts";

const ref = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(value);
const timestamp = (value) =>
  typeof value === "string" &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
const matches = (doc, expected) =>
  doc &&
  (doc.shippingClass ?? "") === (expected.shippingClass ?? "") &&
  ["weight", "length", "width", "height"].every(
    (field) => (doc[field] ?? "") === (expected[field] ?? ""),
  ) &&
  isDeepStrictEqual(
    productMediaPaths(doc.image, doc.galleryImages),
    productMediaPaths(expected.image, expected.galleryImages),
  ) &&
  (!("attributeTerms" in expected) ||
    (isDeepStrictEqual(doc.categories ?? [], expected.categories ?? []) &&
      isDeepStrictEqual(doc.tags ?? [], expected.tags ?? []))) &&
  Object.entries(expected).every(([key, value]) => isDeepStrictEqual(doc[key], value));
const empty = (value) =>
  value === undefined ||
  value === null ||
  value === "" ||
  value === false ||
  value === 0 ||
  (Array.isArray(value) && value.length === 0);

const productExtras = [
  "brands",
  "externalUrl",
  "externalButtonText",
  "externalPriceEnabled",
  "externalSalePriceEnabled",
  "costCents",
  "virtual",
  "downloadFiles",
  "downloadLimit",
  "downloadExpiryDays",
  "groupedProducts",
  "externalCurrency",
  "externalSalePriceCents",
  "externalSaleStartsOn",
  "externalSaleEndsOn",
];
const variantExtras = [
  "downloadFiles",
  "downloadLimit",
  "downloadExpiryDays",
  "costOverrideEnabled",
  "costCents",
  "additionalCurrencyPrices",
];

/** Compare a protected, host-observed snapshot with the bounded import projection. */
export function reconcileVariableCatalog({ source, mappings, options, targets }) {
  const plan = planWooVariableCatalog(source, mappings, options);
  const report = {
    scope: "mapped-variable-catalog",
    reconciled: false,
    canCutOver: false,
    blockers: [],
    counts: { products: 0, variants: 0, matchedProducts: 0, matchedVariants: 0 },
  };
  const block = (code) => {
    report.blockers.push(code);
  };
  if (!plan.request) {
    block("unmapped_source");
    return report;
  }
  if (
    !ref(targets?.evidenceRef) ||
    !timestamp(targets?.observedAt) ||
    !Array.isArray(targets.products) ||
    !Array.isArray(targets.attributes) ||
    !Array.isArray(targets.terms) ||
    targets.products.length > 100 ||
    targets.attributes.length > 1000 ||
    targets.terms.length > 1000
  ) {
    block("invalid_target_observation");
    return report;
  }
  const linkedProducts = plan.request.linkedProducts ?? [];
  const linkedObservations = targets.linkedProducts ?? [];
  if (!Array.isArray(linkedObservations) || linkedObservations.length !== linkedProducts.length) {
    block("linked_product_observation");
    return report;
  }
  for (const link of linkedProducts) {
    const observations = linkedObservations.filter((row) => row?.sourceId === link.sourceId);
    const observed = observations[0];
    const variants = observed?.variants;
    if (
      observations.length !== 1 ||
      observed.productId !== link.productId ||
      observed.document?.productType !== "simple" ||
      observed.document?.published !== true ||
      !Array.isArray(variants) ||
      variants.length !== 1 ||
      variants[0]?.document?.product !== link.productId ||
      variants[0]?.document?.sku !== link.sku ||
      variants[0]?.document?.published !== true
    ) {
      block("linked_product_mismatch");
    }
  }
  const resolveLink = (id) =>
    linkedProducts.find((row) => row.sourceId === id)?.productId ??
    variableCatalogImportedId(options.sourceKey, "product", id);
  const unique = (rows, key) =>
    rows.every((row) => ref(row?.[key])) &&
    new Set(rows.map((row) => row[key])).size === rows.length;
  if (!unique(targets.attributes, "id") || !unique(targets.terms, "id")) {
    block("duplicate_or_invalid_attribute_observation");
    return report;
  }
  const attributes = new Map(targets.attributes.map((row) => [row.id, row]));
  const terms = new Map(targets.terms.map((row) => [row.id, row]));
  const expectedAttributes = new Set();
  const expectedTerms = new Set();
  for (const mapping of mappings) {
    for (const binding of mapping.attributes) {
      expectedAttributes.add(binding.targetAttributeId);
      const attribute = attributes.get(binding.targetAttributeId);
      if (attribute?.published !== true || attribute.name !== binding.sourceName) {
        block("attribute_mismatch");
      }
      for (const item of binding.terms) {
        expectedTerms.add(item.targetTermId);
        const term = terms.get(item.targetTermId);
        if (
          term?.published !== true ||
          term.attribute !== binding.targetAttributeId ||
          term.name !== item.option
        ) {
          block("term_mismatch");
        }
      }
    }
  }
  if (attributes.size !== expectedAttributes.size || terms.size !== expectedTerms.size) {
    block("extra_attribute_observation");
  }
  for (const kind of ["categories", "tags"]) {
    const bindings = plan.request.products.flatMap((product) => product[kind] ?? []);
    if (!bindings.length) {
      continue;
    }
    const rows = targets[kind];
    if (!Array.isArray(rows) || rows.length > 5000 || !unique(rows, "id")) {
      block("invalid_" + kind + "_observation");
      continue;
    }
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const { id, path } of bindings) {
      let current = id;
      const seen = new Set();
      for (let index = path.length - 1; index >= 0; index--) {
        const row = byId.get(current);
        if (!row || seen.has(current) || row.published !== true || row.name !== path[index]) {
          block(kind + "_mismatch");
          break;
        }
        seen.add(current);
        current = row.parent || undefined;
      }
      if (current !== undefined) {
        block(kind + "_mismatch");
      }
    }
  }
  const observed = new Map();
  const targetIds = new Set();
  for (const row of targets.products) {
    if (
      !Number.isSafeInteger(row?.sourceId) ||
      observed.has(row.sourceId) ||
      !ref(row.productId) ||
      targetIds.has(row.productId) ||
      !Array.isArray(row.variants) ||
      row.variants.length > 500
    ) {
      block("invalid_product_observation");
      return report;
    }
    observed.set(row.sourceId, row);
    targetIds.add(row.productId);
  }
  const shippingBindings = plan.request.products
    .flatMap((product) => [
      product.shippingClass,
      ...product.variants.map((variant) => variant.shippingClass),
    ])
    .filter(Boolean);
  if (shippingBindings.length) {
    const rows = targets.shippingClasses;
    if (!Array.isArray(rows) || rows.length > 5000 || !unique(rows, "id")) {
      block("invalid_shipping_class_observation");
    } else {
      const observed = new Map(rows.map((row) => [row.id, row]));
      for (const binding of shippingBindings) {
        const row = observed.get(binding.id);
        if (row?.published !== true || row.name !== binding.name) {
          block("shipping_class_mismatch");
        }
      }
    }
  }
  const normalize = (entry) => {
    const normalized = entry;
    if (!entry.measurements) {
      return normalized;
    }
    const measurements = normalizeProductMeasurements(
      entry.measurements,
      plan.request.measurementUnits ?? {},
      targets.measurementUnits ?? {},
    );
    if (!measurements) {
      return null;
    }
    return { ...normalized, measurements };
  };
  for (const sourceProduct of plan.request.products) {
    const product = normalize(sourceProduct);
    if (!product) {
      block("measurement_units_unverified");
      continue;
    }
    report.counts.products++;
    report.counts.variants += product.variants.length;
    const row = observed.get(product.sourceId);
    const productId = variableCatalogImportedId(options.sourceKey, "product", product.sourceId);
    if (
      row?.productId !== productId ||
      !matches(
        {
          ...row.document,
          customsCommodityCode: row.document.customsCommodityCode ?? "",
          customsCountryOfOrigin: row.document.customsCountryOfOrigin ?? "",
          customsDescription: row.document.customsDescription ?? "",
          shortDescription: row.document.shortDescription ?? "",
          featured: row.document.featured ?? false,
          purchaseNote: row.document.purchaseNote ?? "",
        },
        variableCatalogProductDocument(product, options.sourceKey, linkedProducts),
      ) ||
      !isDeepStrictEqual(
        row.document.descriptiveAttributeTerms ?? [],
        product.descriptiveBindings?.flatMap((binding) => binding.termIds) ?? [],
      ) ||
      (!product.sku && !empty(row.document.sku)) ||
      !isDeepStrictEqual(
        row.document.defaultVariationTerms ?? [],
        [...(product.defaultTermIds ?? [])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
      ) ||
      !isDeepStrictEqual(
        row.document.upsells ?? [],
        (product.upsellSourceIds ?? []).map(resolveLink),
      ) ||
      !isDeepStrictEqual(
        row.document.crossSells ?? [],
        (product.crossSellSourceIds ?? []).map(resolveLink),
      ) ||
      productExtras.some((key) => !empty(row.document[key])) ||
      (!product.sharedStock &&
        ((row.document.backorders !== undefined && row.document.backorders !== "no") ||
          (row.document.sharedStockEnabled !== undefined &&
            row.document.sharedStockEnabled !== false) ||
          (row.document.sharedStockQuantity !== undefined &&
            row.document.sharedStockQuantity !== 0))) ||
      (product.lowStockAmount === undefined &&
        row.document.lowStockAmountOverride !== undefined &&
        row.document.lowStockAmountOverride?.enabled !== false)
    ) {
      block("product_mismatch");
      continue;
    }
    report.counts.matchedProducts++;
    const variants = new Map();
    for (const variant of row.variants) {
      if (
        !Number.isSafeInteger(variant?.sourceId) ||
        variants.has(variant.sourceId) ||
        !ref(variant.variantId) ||
        targetIds.has(variant.variantId)
      ) {
        block("invalid_variant_observation");
        continue;
      }
      variants.set(variant.sourceId, variant);
      targetIds.add(variant.variantId);
    }
    if (variants.size !== product.variants.length) {
      block("variant_set_mismatch");
    }
    for (const sourceVariant of product.variants) {
      const variant = normalize(sourceVariant);
      if (!variant) {
        block("measurement_units_unverified");
        continue;
      }
      const actual = variants.get(variant.sourceId);
      const variantId = variableCatalogImportedId(options.sourceKey, "variant", variant.sourceId);
      if (
        actual?.variantId !== variantId ||
        !matches(
          {
            ...actual.document,
            customsCommodityCode: actual.document.customsCommodityCode ?? "",
            customsCountryOfOrigin: actual.document.customsCountryOfOrigin ?? "",
            customsDescription: actual.document.customsDescription ?? "",
          },
          variableCatalogVariantDocument(variant, productId),
        ) ||
        (!variant.mpn && !empty(actual.document.mpn)) ||
        (!variant.gtin && !empty(actual.document.gtin)) ||
        (!variant.purchaseNote && !empty(actual.document.purchaseNote)) ||
        (!variant.saleStartsOn && !empty(actual.document.saleStartsOn)) ||
        (!variant.saleEndsOn && !empty(actual.document.saleEndsOn)) ||
        (!variant.stockSource &&
          actual.document.stockSource !== undefined &&
          actual.document.stockSource !== "variant") ||
        (variant.lowStockAmount === undefined &&
          ((actual.document.lowStockAmountOverrideEnabled !== undefined &&
            actual.document.lowStockAmountOverrideEnabled !== false) ||
            !empty(actual.document.lowStockAmount))) ||
        variantExtras.some((key) => !empty(actual.document[key]))
      ) {
        block("variant_mismatch");
      } else {
        report.counts.matchedVariants++;
      }
    }
  }
  if (observed.size !== plan.request.products.length) {
    block("product_set_mismatch");
  }
  report.blockers = [...new Set(report.blockers)];
  report.reconciled = report.blockers.length === 0;
  return report;
}

async function main() {
  const [path, ...extra] = process.argv.slice(2);
  if (!path || extra.length) {
    throw new Error("Invalid arguments.");
  }
  const report = reconcileVariableCatalog(JSON.parse(await readFile(path, "utf8")));
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  if (!report.reconciled) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    process.stderr.write("Unable to reconcile variable catalog observations.\n");
    process.exitCode = 2;
  });
}
