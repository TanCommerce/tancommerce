import { normalizeProductCustoms } from "./product-customs.ts";
import { parseCatalogVariant } from "./catalog-variant.ts";
import { posBarcodeSchema } from "./pos-barcode.ts";
import {
  encodeWooCsvDescription,
  formatProductCsvPrice,
  serializeProductCsvColumns,
} from "./product-csv.ts";
import type { IndexedDocumentRecord } from "@tanstack/cms-core/storage";
import { z } from "zod";

type Document = IndexedDocumentRecord;
const strings = z.array(z.string().min(1));
const productSchema = z.object({
  title: z.string().min(1),
  sku: z.string().min(1),
  mpn: z.string().default(""),
  description: z.string().default(""),
  purchaseNote: z.string().max(2000).default(""),
  customsCommodityCode: z.string().default(""),
  customsCountryOfOrigin: z.string().default(""),
  customsDescription: z.string().default(""),
  shortDescription: z.string().default(""),
  featured: z.boolean().default(false),
  catalogVisibility: z.enum(["visible", "catalog", "search", "hidden"]).default("visible"),
  taxStatus: z.enum(["taxable", "shipping", "none"]).default("taxable"),
  taxClass: z.string().default(""),
  reviewsEnabled: z.boolean().default(true),
  soldIndividually: z.boolean().default(false),
  menuOrder: z.int().nonnegative().default(0),
  attributeTerms: strings.min(1),
  descriptiveAttributeTerms: strings.default([]),
  defaultVariationTerms: strings.default([]),
  sharedStockEnabled: z.boolean().default(false),
  sharedStockQuantity: z.int().nonnegative().default(0),
  backorders: z.enum(["no", "notify", "allow"]).default("no"),
  lowStockAmountOverride: z
    .object({
      enabled: z.boolean(),
      amount: z.int().nonnegative(),
    })
    .default({ enabled: false, amount: 0 }),
});
const variantSchema = z.object({
  product: z.string().min(1),
  sku: z.string().min(1),
  mpn: z.string().default(""),
  purchaseNote: z.string().max(2000).default(""),
  gtin: z.union([z.literal(""), posBarcodeSchema]).default(""),
  customsCommodityCode: z.string().default(""),
  customsCountryOfOrigin: z.string().default(""),
  customsDescription: z.string().default(""),
  variationAttributeTerms: strings,
  variationAnyAttributes: strings.default([]),
  variationMenuOrder: z.int().nonnegative().default(0),
  stockSource: z.enum(["variant", "product"]).default("variant"),
  isActive: z.boolean(),
  virtual: z.boolean().default(false),
  salePriceEnabled: z.boolean().default(false),
  salePriceCents: z.string().default(""),
  saleStartsOn: z.union([z.iso.date(), z.literal("")]).optional(),
  saleEndsOn: z.union([z.iso.date(), z.literal("")]).optional(),
  lowStockAmountOverrideEnabled: z.boolean().default(false),
  lowStockAmount: z.int().nonnegative().default(0),
});
const named = z.object({ name: z.string().min(1) });
const termSchema = named.extend({ attribute: z.string().min(1) });
const columns = [
  "ID",
  "Type",
  "SKU",
  "GTIN, UPC, EAN, or ISBN",
  "MPN",
  "Name",
  "Published",
  "Visibility in catalog",
  "Description",
  "Short description",
  "Purchase note",
  "Is featured?",
  "Commodity code (HS code)",
  "Country of origin",
  "Customs description",
  "Date sale price starts",
  "Date sale price ends",
  "Tax status",
  "Tax class",
  "In stock?",
  "Stock",
  "Low stock amount",
  "Backorders allowed?",
  "Sold individually?",
  "Allow customer reviews?",
  "Sale price",
  "Regular price",
  "Parent",
  "Position",
  "TanCommerce currency",
] as const;

function fail(reason: string): never {
  throw new TypeError(reason);
}

function safeSku(sku: string) {
  return (
    sku === sku.trim() && sku.length > 0 && !/^(?:id:|[=+\-@])/i.test(sku) && !/[\\,\r\n]/.test(sku)
  );
}

function optionName(value: string) {
  if (!value || /[\\\r\n]/.test(value)) {
    fail("Attribute names containing backslashes or line breaks cannot be exported.");
  }
  return value.replaceAll(",", String.raw`\,`);
}

function policy(value: "no" | "notify" | "allow") {
  return value === "allow" ? "1" : value === "notify" ? "notify" : "0";
}

function unsupportedFields(doc: Document["doc"]) {
  if (doc.downloadable === true || (doc.virtual === true && doc.productType === "variable")) {
    fail("Product-level virtual or downloadable settings require a separate export adapter.");
  }
  for (const key of [
    "categories",
    "tags",
    "brands",
    "upsells",
    "crossSells",
    "downloadFiles",
    "additionalCurrencyPrices",
  ]) {
    if (Array.isArray(doc[key]) && doc[key].length) {
      fail(`The ${key} field requires a separate export adapter.`);
    }
  }
  for (const key of ["image", "shippingClass", "weight", "length", "width", "height"]) {
    if (doc[key] !== undefined && doc[key] !== null && doc[key] !== "" && doc[key] !== 0) {
      fail(`The ${key} field requires a separate export adapter.`);
    }
  }
  if (
    doc.costOverrideEnabled === true ||
    (typeof doc.costCents === "number" && doc.costCents !== 0)
  ) {
    fail("Product costs require a separate export adapter.");
  }
}

export function variableProductCsvRows(input: {
  product: Document;
  variants: Array<Document>;
  attributes: Array<Document>;
  terms: Array<Document>;
}) {
  const { product, variants, attributes, terms } = input;
  unsupportedFields(product.doc);
  const p = productSchema.parse(product.doc);
  if (p.lowStockAmountOverride.enabled && !p.sharedStockEnabled) {
    fail("WooCommerce CSV requires managed parent stock for a parent low-stock override.");
  }
  if (!safeSku(p.sku) || !variants.length) {
    fail("A unique parent SKU and at least one variation are required.");
  }
  const attributeById = new Map(
    attributes.filter((row) => row.published).map((row) => [row.id, named.parse(row.doc)]),
  );
  const termById = new Map(
    terms.filter((row) => row.published).map((row) => [row.id, termSchema.parse(row.doc)]),
  );
  const assigned = [...p.attributeTerms, ...p.descriptiveAttributeTerms];
  if (new Set(assigned).size !== assigned.length) {
    fail("Duplicate attribute values cannot be exported.");
  }
  const groups = new Map<string, { name: string; terms: Array<string>; variation: boolean }>();
  for (const [ids, variation] of [
    [p.attributeTerms, true],
    [p.descriptiveAttributeTerms, false],
  ] as const) {
    for (const id of ids) {
      const term = termById.get(id);
      const attribute = term && attributeById.get(term.attribute);
      if (!term || !attribute) {
        fail("An attribute or term reference is missing.");
      }
      const group = groups.get(term.attribute) ?? { name: attribute.name, terms: [], variation };
      if (group.variation !== variation) {
        fail("An attribute cannot be both descriptive and used for variations.");
      }
      group.terms.push(id);
      groups.set(term.attribute, group);
    }
  }
  const groupList = [...groups.entries()];
  if (
    groupList.length > 100 ||
    new Set(groupList.map(([, g]) => g.name.toLowerCase())).size !== groupList.length
  ) {
    fail("Attribute names must be distinct and the product must have at most 100 attributes.");
  }
  if (
    p.defaultVariationTerms.some((id) => !p.attributeTerms.includes(id)) ||
    new Set(p.defaultVariationTerms.map((id) => termById.get(id)?.attribute)).size !==
      p.defaultVariationTerms.length
  ) {
    fail("Default variation choices are invalid.");
  }
  const parent: Record<string, string> = {
    Type: "variable",
    SKU: p.sku,
    MPN: p.mpn,
    Name: p.title,
    Published: product.published ? "1" : "-1",
    "Visibility in catalog": p.catalogVisibility,
    Description: encodeWooCsvDescription(p.description),
    "Purchase note": encodeWooCsvDescription(p.purchaseNote),
    "Commodity code (HS code)": normalizeProductCustoms(p).customsCommodityCode,
    "Country of origin": normalizeProductCustoms(p).customsCountryOfOrigin,
    "Customs description": normalizeProductCustoms(p).customsDescription,
    "Short description": encodeWooCsvDescription(p.shortDescription),
    "Is featured?": p.featured ? "1" : "0",
    "Tax status": p.taxStatus,
    "Tax class": p.taxClass,
    "In stock?":
      p.sharedStockEnabled && p.sharedStockQuantity === 0
        ? p.backorders === "no"
          ? "0"
          : "backorder"
        : "1",
    Stock: p.sharedStockEnabled ? String(p.sharedStockQuantity) : "",
    "Low stock amount": p.lowStockAmountOverride.enabled
      ? String(p.lowStockAmountOverride.amount)
      : "",
    "Backorders allowed?": policy(p.backorders),
    "Sold individually?": p.soldIndividually ? "1" : "0",
    "Allow customer reviews?": p.reviewsEnabled ? "1" : "0",
    Position: String(p.menuOrder),
  };
  for (const [, group] of groupList) {
    const names = group.terms.map((id) => termById.get(id)!.name.toLowerCase());
    if (new Set(names).size !== names.length) {
      fail("Attribute values must have distinct names.");
    }
  }
  for (const [index, [, group]] of groupList.entries()) {
    const prefix = `Attribute ${index + 1}`;
    parent[`${prefix} name`] = group.name;
    parent[`${prefix} value(s)`] = group.terms
      .map((id) => optionName(termById.get(id)!.name))
      .join(", ");
    parent[`${prefix} visible`] = "1";
    parent[`${prefix} global`] = "0";
    const defaultId = group.terms.find((id) => p.defaultVariationTerms.includes(id));
    if (defaultId) {
      parent[`${prefix} default`] = termById.get(defaultId)!.name;
    }
  }
  const rows = [parent];
  const currencies = new Set<string>();
  for (const variant of variants) {
    unsupportedFields(variant.doc);
    const v = variantSchema.parse(variant.doc);
    const parsed = parseCatalogVariant(
      { id: variant.id, doc: variant.doc },
      { productBackorders: p.backorders },
    );
    if (
      !parsed ||
      v.product !== product.id ||
      !safeSku(v.sku) ||
      !v.isActive ||
      !variant.published
    ) {
      fail("Only valid, published and active variations with unique SKUs can be exported.");
    }
    if (v.lowStockAmountOverrideEnabled && !parsed.trackInventory) {
      fail("WooCommerce CSV requires managed variation stock for a variation low-stock override.");
    }
    currencies.add(parsed.currency);
    if (currencies.size !== 1 || (v.stockSource === "product" && !p.sharedStockEnabled)) {
      fail("Variations must use one currency and valid shared stock.");
    }
    if (
      v.salePriceEnabled &&
      (!/^(?:0|[1-9]\d*)$/.test(v.salePriceCents) ||
        !Number.isSafeInteger(Number(v.salePriceCents)) ||
        Number(v.salePriceCents) >= parsed.regularAmount)
    ) {
      fail("The variation sale price is invalid.");
    }
    if (v.saleStartsOn && v.saleEndsOn && v.saleStartsOn > v.saleEndsOn) {
      fail("The variation sale dates are invalid.");
    }
    const selected = v.variationAttributeTerms;
    const any = v.variationAnyAttributes;
    if (
      new Set(selected).size !== selected.length ||
      new Set(any).size !== any.length ||
      selected.some((id) => !p.attributeTerms.includes(id)) ||
      any.some((id) => !groups.get(id)?.variation)
    ) {
      fail("Variation attribute choices are invalid.");
    }
    const row: Record<string, string> = {
      Type: v.virtual ? "variation, virtual" : "variation",
      SKU: v.sku,
      "GTIN, UPC, EAN, or ISBN": v.gtin,
      MPN: v.mpn,
      "Purchase note": encodeWooCsvDescription(v.purchaseNote),
      Published: "1",
      Parent: p.sku,
      "Commodity code (HS code)": normalizeProductCustoms(v).customsCommodityCode,
      "Country of origin": normalizeProductCustoms(v).customsCountryOfOrigin,
      "Customs description": normalizeProductCustoms(v).customsDescription,
      "Visibility in catalog": "visible",
      "Tax status": p.taxStatus,
      "Tax class": p.taxClass,
      "In stock?":
        v.stockSource === "product"
          ? p.sharedStockQuantity > 0
            ? "1"
            : p.backorders === "no"
              ? "0"
              : "backorder"
          : parsed.onBackorder
            ? "backorder"
            : parsed.inStock
              ? "1"
              : "0",
      // Woo's CSV importer treats a blank variation stock cell as inheritance.
      Stock:
        v.stockSource === "product" ? "" : parsed.trackInventory ? String(parsed.inventory) : "",
      "Low stock amount": v.lowStockAmountOverrideEnabled ? String(v.lowStockAmount) : "",
      "Backorders allowed?": policy(v.stockSource === "product" ? p.backorders : parsed.backorders),
      "Regular price": formatProductCsvPrice(parsed.regularAmount, parsed.currency),
      "Sale price": v.salePriceEnabled
        ? formatProductCsvPrice(Number(v.salePriceCents), parsed.currency)
        : "",
      "Date sale price starts": v.saleStartsOn ?? "",
      "Date sale price ends": v.saleEndsOn ?? "",
      Position: String(v.variationMenuOrder),
      "TanCommerce currency": parsed.currency,
    };
    for (const [index, [id, group]] of groupList.entries()) {
      if (!group.variation) {
        continue;
      }
      const matches = group.terms.filter((term) => selected.includes(term));
      if (matches.length + Number(any.includes(id)) !== 1) {
        fail("Each variation must select one value or any value for every variation attribute.");
      }
      const prefix = `Attribute ${index + 1}`;
      row[`${prefix} name`] = group.name;
      row[`${prefix} value(s)`] = matches.length ? optionName(termById.get(matches[0])!.name) : "";
      row[`${prefix} global`] = "0";
    }
    rows.push(row);
  }
  const headers: Array<string> = [...columns];
  for (let index = 1; index <= groupList.length; index++) {
    for (const field of ["name", "value(s)", "visible", "global", "default"]) {
      headers.push(`Attribute ${index} ${field}`);
    }
  }
  return { headers, rows };
}

export function variableProductCsvHeaders() {
  return [...columns];
}

export function serializeVariableProductCsv(
  headers: Array<string>,
  rows: Array<Record<string, string>>,
) {
  return serializeProductCsvColumns(headers, rows);
}
