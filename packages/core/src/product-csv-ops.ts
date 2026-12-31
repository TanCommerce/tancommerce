import { productMediaPaths } from "./product-media.ts";
import { normalizeProductCustoms } from "./product-customs.ts";
import { loadStoreDimensionUnit, resolveProductDimensions } from "./shipping-dimensions.ts";
import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import type { IndexedDocumentRecord, StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import {
  productAttributeCollection,
  productAttributeTermCollection,
  productCategoryCollection,
  productCollection,
  productTagCollection,
  productVariantCollection,
  shippingClassCollection,
  catalogCurrencies,
} from "./collections/index.ts";
import { STAFF_ROLES } from "./access.ts";
import { parseCatalogVariant } from "./catalog-variant.ts";
import { safeExternalUrl } from "./external-product.ts";
import { posBarcodeSchema } from "./pos-barcode.ts";
import { saleDateSchema } from "./sale-pricing.ts";
import { loadStoreWeightUnit } from "./shipping-weight.ts";
import {
  encodeWooCsvDescription,
  formatProductCsvPrice,
  PRODUCT_CSV_MAX_ROWS,
  serializeProductCsv,
} from "./product-csv.ts";
import type { CommerceProductCsvExtension } from "./types.ts";
import {
  serializeVariableProductCsv,
  variableProductCsvHeaders,
  variableProductCsvRows,
} from "./variable-product-csv.ts";

const exportInput = z.strictObject({
  skus: z
    .array(
      z
        .string()
        .min(1)
        .max(200)
        .refine((sku) => sku === sku.trim()),
    )
    .min(1)
    .max(100)
    .refine((skus) => new Set(skus).size === skus.length)
    .optional(),
});
const productSchema = z
  .object({
    title: z.string().trim().min(1),
    slug: z.string().default(""),
    sku: z.string().default(""),
    mpn: z.string().default(""),
    productType: z
      .enum(["simple", "variable", "subscription", "digital", "bundle", "external", "grouped"])
      .default("simple"),
    published: z.boolean().optional(),
    catalogVisibility: z.enum(["visible", "catalog", "search", "hidden"]).default("visible"),
    description: z.string().default(""),
    purchaseNote: z.string().max(2000).default(""),
    customsCommodityCode: z.string().default(""),
    customsCountryOfOrigin: z.string().default(""),
    customsDescription: z.string().default(""),
    shortDescription: z.string().default(""),
    featured: z.boolean().default(false),
    categories: z.array(z.string()).default([]),
    tags: z.array(z.string()).default([]),
    brands: z.array(z.string()).default([]),
    upsells: z.array(z.string()).default([]),
    crossSells: z.array(z.string()).default([]),
    image: z.unknown().optional(),
    galleryImages: z.array(z.object({ image: z.unknown() })).default([]),
    reviewsEnabled: z.boolean().default(true),
    soldIndividually: z.boolean().default(false),
    costCents: z.number().int().nonnegative().default(0),
    virtual: z.boolean().default(false),
    downloadFiles: z.array(z.object({ assetId: z.string(), name: z.string() })).default([]),
    downloadLimit: z.number().int().nonnegative().default(0),
    downloadExpiryDays: z.number().int().nonnegative().default(0),
    taxStatus: z.enum(["taxable", "shipping", "none"]).default("taxable"),
    taxClass: z.string().default(""),
    shippingClass: z.string().optional(),
    weight: z.string().default(""),
    length: z.string().default(""),
    width: z.string().default(""),
    height: z.string().default(""),
    menuOrder: z.number().int().default(0),
    backorders: z.enum(["no", "notify", "allow"]).default("no"),
    lowStockAmountOverride: z
      .object({
        enabled: z.boolean().default(false),
        amount: z.number().int().nonnegative().default(0),
      })
      .default({ enabled: false, amount: 0 }),
  })
  .passthrough();
const variantSchema = z.object({
  product: z.string().min(1),
  sku: z.string().trim().min(1),
  gtin: z.union([z.literal(""), posBarcodeSchema]).default(""),
  priceCents: z.number().int().nonnegative(),
  currency: z.enum(catalogCurrencies),
  salePriceEnabled: z.boolean().default(false),
  salePriceCents: z.string().default(""),
  costOverrideEnabled: z.boolean().default(false),
  costCents: z.number().int().nonnegative().default(0),
  saleStartsOn: z.string().optional(),
  saleEndsOn: z.string().optional(),
  inventory: z.number().int().nonnegative().default(0),
  trackInventory: z.boolean().default(true),
  stockStatus: z.enum(["in_stock", "out_of_stock", "on_backorder"]).default("in_stock"),
  backorders: z.enum(["inherit", "no", "notify", "allow"]).default("inherit"),
  isActive: z.boolean().default(true),
  virtual: z.boolean().default(false),
  downloadFiles: z.array(z.object({ assetId: z.string(), name: z.string() })).default([]),
  downloadLimit: z.number().int().nonnegative().default(0),
  downloadExpiryDays: z.number().int().nonnegative().default(0),
  weight: z.string().default(""),
  length: z.string().default(""),
  width: z.string().default(""),
  height: z.string().default(""),
  lowStockAmountOverrideEnabled: z.boolean().default(false),
  lowStockAmount: z.number().int().nonnegative().default(0),
  published: z.boolean().optional(),
});
const taxonomySchema = z
  .object({ name: z.string().trim().min(1), parent: z.string().optional() })
  .passthrough();
const shippingClassSchema = z.object({ name: z.string().trim().min(1) }).passthrough();

type CsvUnsupportedProduct = Readonly<{
  productId: string;
  title: string;
  productType: string;
  reason: string;
}>;
type CsvOmission = Readonly<{
  productId: string;
  title: string;
  field: string;
  reason: string;
}>;
type Document = IndexedDocumentRecord;

async function requireStaff(context: CmsOpContext) {
  const { request, session } = context;
  if (
    !request ||
    !["api", "human"].includes(context.actor) ||
    session.agent ||
    !session.isAuthenticated ||
    !session.user?.id ||
    !STAFF_ROLES.some((role) => role === session.role) ||
    session.scope?.apiKeyId ||
    session.scope?.collections
  ) {
    throw new CmsError(
      "Product CSV export requires an authenticated CMS staff session.",
      "FORBIDDEN",
    );
  }
  const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
  assertCollectionAccess(session, productCollection.name, "read");
  assertCollectionAccess(session, productVariantCollection.name, "read");
  return session;
}

async function readAll(storage: Pick<StorageOps, "queryDocuments">, collection: string) {
  const items: Array<Document> = [];
  let offset = 0;
  while (true) {
    const page = await storage.queryDocuments({
      collections: [collection],
      publishedOnly: false,
      sort: { field: "id", dir: "asc" },
      limit: 100,
      offset,
    });
    items.push(...page.items);
    offset += page.items.length;
    if (page.items.length === 0 || offset >= page.total) {
      break;
    }
    if (items.length > PRODUCT_CSV_MAX_ROWS) {
      throw new CmsError("Product CSV export exceeds the supported document limit.", "CONFLICT");
    }
  }
  return items.filter((item) => !item.deletedAt);
}

function taxonomyPath(id: string, terms: Map<string, { name: string; parent?: string }>) {
  const names: Array<string> = [];
  const visited = new Set<string>();
  let currentId: string | undefined = id;
  while (currentId) {
    if (visited.has(currentId)) {
      throw new TypeError("Category hierarchy contains a cycle.");
    }
    visited.add(currentId);
    const current: { name: string; parent?: string } | undefined = terms.get(currentId);
    if (!current) {
      throw new TypeError("A product category reference is missing.");
    }
    names.unshift(current.name);
    currentId = current.parent;
    if (names.length > 32) {
      throw new TypeError("Category hierarchy exceeds the supported depth.");
    }
  }
  return names.join(" > ");
}

function csvTaxonomyValue(value: string) {
  if (value.includes("\\")) {
    throw new TypeError("Taxonomy names containing backslashes cannot be exported safely.");
  }
  return value.replaceAll(",", String.raw`\,`);
}

function valuesFor(ids: ReadonlyArray<string>, terms: Map<string, string>) {
  return ids.map((id) => {
    const value = terms.get(id);
    if (!value) {
      throw new TypeError("A product taxonomy reference is missing.");
    }
    return csvTaxonomyValue(value);
  });
}

function exportLinkedSkus(
  productId: string,
  doc: { title: string; upsells: ReadonlyArray<string>; crossSells: ReadonlyArray<string> },
  linkSkus: Map<string, string>,
  omissions: Array<CsvOmission>,
) {
  function linkedSkus(ids: ReadonlyArray<string>, field: string) {
    const skus = ids.map((id) => linkSkus.get(id));
    if (skus.some((sku) => !sku) || new Set(ids).size !== ids.length || ids.includes(productId)) {
      omissions.push({
        productId,
        title: doc.title,
        field,
        reason:
          "A linked product lacks a unique, representable simple or published variable parent SKU. The entire field was omitted.",
      });
      return "";
    }
    return skus.join(", ");
  }
  return {
    upsells: linkedSkus(doc.upsells, "Upsells"),
    crossSells: linkedSkus(doc.crossSells, "Cross-sells"),
  };
}

const externalCsvFields = z.object({
  externalUrl: z.string().default(""),
  externalButtonText: z.string().default(""),
  externalPriceEnabled: z.boolean().default(false),
  externalPriceCents: z.number().int().nonnegative().default(0),
  externalCurrency: z.string().default(""),
  externalSalePriceEnabled: z.boolean().default(false),
  externalSalePriceCents: z.string().default(""),
  externalSaleStartsOn: z.string().default(""),
  externalSaleEndsOn: z.string().default(""),
});

function nonVariantProductRow(input: {
  product: { id: string; published: boolean };
  doc: z.infer<typeof productSchema>;
  categories: Map<string, { name: string; parent?: string }>;
  tags: Map<string, string>;
  shippingClasses: Map<string, string>;
  linkSkus: Map<string, string>;
  recommendationSkus: Map<string, string>;
  weightUnit: Awaited<ReturnType<typeof loadStoreWeightUnit>>;
  dimensionUnit: Awaited<ReturnType<typeof loadStoreDimensionUnit>>;
}): { row: Record<string, string>; omissions: Array<CsvOmission> } {
  const {
    product,
    doc,
    categories,
    tags,
    shippingClasses,
    linkSkus,
    recommendationSkus,
    weightUnit,
    dimensionUnit,
  } = input;
  const isExternal = doc.productType === "external";
  const fields = externalCsvFields.parse(isExternal ? doc : {});
  const url = safeExternalUrl(fields.externalUrl);
  if (isExternal && (fields.externalUrl || product.published) && !url) {
    throw new TypeError("External destination must be an HTTP or HTTPS URL without credentials.");
  }
  const currency = catalogCurrencies.find((value) => value === fields.externalCurrency);
  if (fields.externalPriceEnabled && !currency) {
    throw new TypeError("External display price requires a supported currency.");
  }
  const sale = fields.externalSalePriceCents;
  if (
    fields.externalSalePriceEnabled &&
    (!fields.externalPriceEnabled ||
      !/^(?:0|[1-9]\d*)$/.test(sale) ||
      !Number.isSafeInteger(Number(sale)) ||
      Number(sale) >= fields.externalPriceCents ||
      (fields.externalSaleStartsOn &&
        !saleDateSchema.safeParse(fields.externalSaleStartsOn).success) ||
      (fields.externalSaleEndsOn && !saleDateSchema.safeParse(fields.externalSaleEndsOn).success) ||
      (fields.externalSaleStartsOn &&
        fields.externalSaleEndsOn &&
        fields.externalSaleStartsOn > fields.externalSaleEndsOn))
  ) {
    throw new TypeError("External sale price or dates are invalid for export.");
  }
  const shippingClass = doc.shippingClass ? shippingClasses.get(doc.shippingClass) : undefined;
  if (doc.shippingClass && !shippingClass) {
    throw new TypeError("A product shipping class reference is missing.");
  }
  const omissions: Array<CsvOmission> = [];
  if (!doc.sku) {
    omissions.push({
      productId: product.id,
      title: doc.title,
      field: "SKU",
      reason: "No stable product SKU is configured.",
    });
  }
  const images = productMediaPaths(doc.image, doc.galleryImages);
  if (images === null) {
    omissions.push({
      productId: product.id,
      title: doc.title,
      field: "Images",
      reason: "Product media must use distinct public CMS media paths with a primary image.",
    });
  }
  if (doc.brands.length) {
    omissions.push({
      productId: product.id,
      title: doc.title,
      field: "Brands",
      reason: "WooCommerce core product CSV has no brand column.",
    });
  }
  if (doc.downloadFiles.length) {
    omissions.push({
      productId: product.id,
      title: doc.title,
      field: "Downloads",
      reason: "Private asset IDs cannot be exported as WooCommerce download URLs.",
    });
  }
  const links = exportLinkedSkus(product.id, doc, recommendationSkus, omissions);
  const dimensions = resolveProductDimensions(doc, {});
  const row: Record<string, string> = {
    Type: isExternal ? "external" : "grouped",
    SKU: doc.sku,
    MPN: doc.mpn,
    Name: doc.title,
    "TanCommerce slug": doc.slug,
    Published: product.published ? "1" : "-1",
    "Visibility in catalog": doc.catalogVisibility,
    Description: encodeWooCsvDescription(doc.description),
    "Purchase note": encodeWooCsvDescription(doc.purchaseNote),
    "Commodity code (HS code)": normalizeProductCustoms(doc).customsCommodityCode,
    "Country of origin": normalizeProductCustoms(doc).customsCountryOfOrigin,
    "Customs description": normalizeProductCustoms(doc).customsDescription,
    "Short description": encodeWooCsvDescription(doc.shortDescription),
    "Is featured?": doc.featured ? "1" : "0",
    "Tax status": doc.taxStatus,
    "Tax class": doc.taxClass,
    ...(isExternal ? { "In stock?": "1", "Backorders allowed?": "0" } : null),
    "Sold individually?": doc.soldIndividually ? "1" : "0",
    "Allow customer reviews?": doc.reviewsEnabled ? "1" : "0",
    Images: images?.join(", ") ?? "",
    Categories: valuesFor(
      doc.categories,
      new Map([...categories].map(([id]) => [id, taxonomyPath(id, categories)])),
    ).join(", "),
    Tags: valuesFor(doc.tags, tags).join(", "),
    "Shipping class": shippingClass ?? "",
    Upsells: links.upsells,
    "Cross-sells": links.crossSells,
    ...(isExternal
      ? { "External URL": url ?? "", "Button text": fields.externalButtonText }
      : null),
    Position: String(doc.menuOrder),
  };
  if (!isExternal) {
    const children = z.array(z.string()).default([]).parse(doc.groupedProducts);
    const skus = children.map((id) => linkSkus.get(id));
    if (
      children.includes(product.id) ||
      new Set(children).size !== children.length ||
      skus.some((sku) => !sku)
    ) {
      omissions.push({
        productId: product.id,
        title: doc.title,
        field: "Grouped products",
        reason:
          "A grouped child lacks a unique, representable simple-product SKU. The entire field was omitted.",
      });
    } else {
      row["Grouped products"] = skus.join(", ");
    }
  }
  if (fields.externalPriceEnabled && currency) {
    row["Regular price"] = formatProductCsvPrice(fields.externalPriceCents, currency);
    row["TanCommerce currency"] = currency;
    if (fields.externalSalePriceEnabled) {
      row["Sale price"] = formatProductCsvPrice(Number(sale), currency);
      row["Date sale price starts"] = fields.externalSaleStartsOn;
      row["Date sale price ends"] = fields.externalSaleEndsOn;
    }
  }
  if (doc.weight) {
    row[`Weight (${weightUnit})`] = doc.weight;
  }
  for (const [axis, label] of [
    ["length", "Length"],
    ["width", "Width"],
    ["height", "Height"],
  ] as const) {
    if (dimensions[axis] !== undefined) {
      row[`${label} (${dimensionUnit})`] = doc[axis];
    }
  }
  return { row, omissions };
}

function productRow(input: {
  product: { id: string; published: boolean };
  doc: z.infer<typeof productSchema>;
  variant: { id: string; published?: boolean };
  variantDoc: z.infer<typeof variantSchema>;
  categories: Map<string, { name: string; parent?: string }>;
  tags: Map<string, string>;
  shippingClasses: Map<string, string>;
  linkSkus: Map<string, string>;
  recommendationSkus: Map<string, string>;
  weightUnit: Awaited<ReturnType<typeof loadStoreWeightUnit>>;
  dimensionUnit: Awaited<ReturnType<typeof loadStoreDimensionUnit>>;
}): { row: Record<string, string>; omissions: Array<CsvOmission> } {
  const {
    product,
    doc,
    variant,
    variantDoc,
    categories,
    tags,
    shippingClasses,
    recommendationSkus,
    weightUnit,
    dimensionUnit,
  } = input;
  if (product.published && variant.published === false) {
    throw new TypeError(
      "Published product has an unpublished variant and cannot be represented safely.",
    );
  }
  const parsedVariant = parseCatalogVariant(
    { id: variant.id, doc: variantDoc },
    { productBackorders: doc.backorders },
  );
  if (!parsedVariant) {
    throw new TypeError("Variant price or inventory data is not valid for catalog export.");
  }
  const categoryNames = valuesFor(
    doc.categories,
    new Map([...categories].map(([id]) => [id, taxonomyPath(id, categories)])),
  );
  const tagNames = valuesFor(doc.tags, tags);
  const shippingClass = doc.shippingClass ? shippingClasses.get(doc.shippingClass) : undefined;
  if (doc.shippingClass && !shippingClass) {
    throw new TypeError("A product shipping class reference is missing.");
  }
  const stockStatus = parsedVariant.onBackorder ? "backorder" : parsedVariant.inStock ? "1" : "0";
  const effectiveWeight = variantDoc.weight || doc.weight;
  const dimensions = resolveProductDimensions(doc, variantDoc);
  const dimensionCells: Record<string, string> = {};
  for (const [axis, label] of [
    ["length", "Length"],
    ["width", "Width"],
    ["height", "Height"],
  ] as const) {
    if (dimensions[axis] !== undefined) {
      dimensionCells[`${label} (${dimensionUnit})`] =
        Number(variantDoc[axis]) > 0 ? variantDoc[axis] : doc[axis];
    }
  }
  const salePrice =
    variantDoc.salePriceEnabled && /^(?:0|[1-9]\d*)$/.test(variantDoc.salePriceCents)
      ? Number(variantDoc.salePriceCents)
      : undefined;
  const costCents = variantDoc.costOverrideEnabled ? variantDoc.costCents : doc.costCents;
  if (
    variantDoc.salePriceEnabled &&
    (salePrice === undefined ||
      !Number.isSafeInteger(salePrice) ||
      salePrice < 0 ||
      salePrice >= variantDoc.priceCents)
  ) {
    throw new TypeError("Variant sale price is not valid for export.");
  }
  const omissions: Array<CsvOmission> = [];
  const images =
    doc.productType === "simple" ? productMediaPaths(doc.image, doc.galleryImages) : [];
  if (
    images === null ||
    (doc.productType !== "simple" && (doc.image || doc.galleryImages.length))
  ) {
    omissions.push({
      productId: product.id,
      title: doc.title,
      field: "Images",
      reason: "Product media must use distinct public CMS media paths on a simple product.",
    });
  }
  if (doc.brands.length > 0) {
    omissions.push({
      productId: product.id,
      title: doc.title,
      field: "Brands",
      reason: "WooCommerce core product CSV has no brand column.",
    });
  }
  if (doc.downloadFiles.length > 0 || variantDoc.downloadFiles.length > 0) {
    omissions.push({
      productId: product.id,
      title: doc.title,
      field: "Downloads",
      reason: "Private TanCommerce asset IDs cannot be exported as WooCommerce download URLs.",
    });
  }
  const { upsells, crossSells } = exportLinkedSkus(product.id, doc, recommendationSkus, omissions);
  const type = ["simple", ...(doc.virtual || variantDoc.virtual ? ["virtual"] : [])].join(", ");
  return {
    row: {
      Type: type,
      SKU: variantDoc.sku,
      "GTIN, UPC, EAN, or ISBN": variantDoc.gtin,
      MPN: doc.mpn,
      Name: doc.title,
      "TanCommerce slug": doc.slug,
      Published: product.published ? "1" : "-1",
      "Visibility in catalog": doc.catalogVisibility,
      Description: encodeWooCsvDescription(doc.description),
      "Purchase note": encodeWooCsvDescription(doc.purchaseNote),
      "Commodity code (HS code)": normalizeProductCustoms(doc).customsCommodityCode,
      "Country of origin": normalizeProductCustoms(doc).customsCountryOfOrigin,
      "Customs description": normalizeProductCustoms(doc).customsDescription,
      "Short description": encodeWooCsvDescription(doc.shortDescription),
      "Is featured?": doc.featured ? "1" : "0",
      "Date sale price starts": variantDoc.saleStartsOn ?? "",
      "Date sale price ends": variantDoc.saleEndsOn ?? "",
      "Tax status": doc.taxStatus,
      "Tax class": doc.taxClass,
      "In stock?": stockStatus,
      Stock: variantDoc.trackInventory ? String(variantDoc.inventory) : "",
      "Low stock amount":
        variantDoc.trackInventory && variantDoc.lowStockAmountOverrideEnabled
          ? String(variantDoc.lowStockAmount)
          : doc.lowStockAmountOverride.enabled
            ? String(doc.lowStockAmountOverride.amount)
            : "",
      "Backorders allowed?":
        parsedVariant.backorders === "notify"
          ? "notify"
          : parsedVariant.backorders === "allow"
            ? "1"
            : "0",
      "Sold individually?": doc.soldIndividually ? "1" : "0",
      "Allow customer reviews?": doc.reviewsEnabled ? "1" : "0",
      "Sale price":
        salePrice === undefined ? "" : formatProductCsvPrice(salePrice, variantDoc.currency),
      "Regular price": formatProductCsvPrice(variantDoc.priceCents, variantDoc.currency),
      Images: images?.join(", ") ?? "",
      Categories: categoryNames.join(", "),
      Tags: tagNames.join(", "),
      Upsells: upsells,
      "Cross-sells": crossSells,
      "Shipping class": shippingClass ?? "",
      "Download limit":
        doc.downloadFiles.length + variantDoc.downloadFiles.length > 0
          ? String(variantDoc.downloadLimit || doc.downloadLimit)
          : "",
      "Download expiry days":
        doc.downloadFiles.length + variantDoc.downloadFiles.length > 0
          ? String(variantDoc.downloadExpiryDays || doc.downloadExpiryDays)
          : "",
      "External URL": "",
      "Button text": "",
      Position: String(doc.menuOrder),
      "Cost of goods": formatProductCsvPrice(costCents, variantDoc.currency),
      "TanCommerce currency": variantDoc.currency,
      ...(effectiveWeight ? { [`Weight (${weightUnit})`]: effectiveWeight } : null),
      ...dimensionCells,
    },
    omissions,
  };
}

export function productCsvOps(extensions: ReadonlyArray<CommerceProductCsvExtension> = []) {
  return [
    defineOp({
      name: "tancommerceExportVariableProductsCsv",
      method: "GET",
      access: "content.read",
      description: "Export a bounded set of variable products as WooCommerce CSV.",
      input: z.strictObject({
        productIds: z
          .array(z.string().min(1).max(200))
          .min(1)
          .max(100)
          .refine((ids) => new Set(ids).size === ids.length),
      }),
      async run(input, context) {
        const session = await requireStaff(context);
        const { assertCollectionAccess, getStorage } = await import("@tanstack/cms-core/server");
        assertCollectionAccess(session, productAttributeCollection.name, "read");
        assertCollectionAccess(session, productAttributeTermCollection.name, "read");
        const storage = await getStorage();
        const [products, variants, attributes, terms] = await Promise.all([
          readAll(storage, productCollection.name),
          readAll(storage, productVariantCollection.name),
          readAll(storage, productAttributeCollection.name),
          readAll(storage, productAttributeTermCollection.name),
        ]);
        const counts = new Map<string, number>();
        for (const row of [...products, ...variants]) {
          const sku = typeof row.doc.sku === "string" ? row.doc.sku.trim().toLowerCase() : "";
          if (sku) {
            counts.set(sku, (counts.get(sku) ?? 0) + 1);
          }
        }
        const rows: Array<Record<string, string>> = [];
        const productRows = new Map<string, Record<string, string>>();
        const variantRows = new Map<string, Record<string, string>>();
        const exportedProducts: Array<string> = [];
        const exportedVariants: Array<string> = [];
        const headers = new Set<string>(variableProductCsvHeaders());
        const unsupported: Array<{ productId: string; reason: string }> = [];
        for (const productId of input.productIds) {
          const product = products.find((row) => row.id === productId);
          try {
            if (!product || product.doc.productType !== "variable") {
              throw new TypeError("A variable product was not found.");
            }
            const children = variants.filter((row) => row.doc.product === productId);
            if (
              [product, ...children].some(
                (row) =>
                  typeof row.doc.sku !== "string" ||
                  counts.get(row.doc.sku.trim().toLowerCase()) !== 1,
              )
            ) {
              throw new TypeError("Parent and variation SKUs must be unique across the catalog.");
            }
            const result = variableProductCsvRows({
              product,
              variants: children,
              attributes,
              terms,
            });
            for (const header of result.headers) {
              headers.add(header);
            }
            rows.push(...result.rows);
            exportedProducts.push(productId);
            productRows.set(productId, result.rows[0]);
            for (const [index, child] of children.entries()) {
              exportedVariants.push(child.id);
              variantRows.set(child.id, result.rows[index + 1]);
            }
          } catch (error) {
            unsupported.push({
              productId,
              reason: error instanceof Error ? error.message : "Product cannot be exported.",
            });
          }
        }
        try {
          const omissions: Array<{ productId: string; field: string; reason: string }> = [];
          for (const extension of extensions) {
            await extension.authorize({ context, action: "export" });
            const result = await extension.exportFields({
              productIds: exportedProducts,
              variantIds: exportedVariants,
              storage,
              context,
            });
            for (const column of extension.columns) {
              headers.add(column);
            }
            for (const [fieldsById, rowsById] of [
              [result.fieldsByProductId, productRows],
              [result.fieldsByVariantId ?? {}, variantRows],
            ] as const) {
              for (const [id, fields] of Object.entries(fieldsById)) {
                const row = rowsById.get(id);
                if (row) {
                  Object.assign(row, fields);
                }
              }
            }
            omissions.push(
              ...result.omissions.filter(
                ({ productId }) => productRows.has(productId) || variantRows.has(productId),
              ),
            );
          }
          return {
            csv: serializeVariableProductCsv([...headers], rows),
            omissions,
            count: rows.filter((row) => row.Type === "variable").length,
            unsupported,
            limitations: [
              "Exports create new products in WooCommerce using local attributes and SKU parent links.",
              "Only published active variations and supported catalog fields are included. Review unsupported products before importing.",
              "WooCommerce 11.4.1 did not persist variation purchase notes through its CSV importer. Verify these fields separately.",
              "The host must verify currency, taxonomy and store settings before importing.",
            ],
          };
        } catch (error) {
          throw new CmsError(
            error instanceof Error ? error.message : "CSV export failed.",
            "CONFLICT",
          );
        }
      },
    }),
    defineOp({
      name: "tancommerceExportProductsCsv",
      method: "GET",
      access: "content.read",
      description:
        "Export supported simple, external and grouped products in WooCommerce 11.4.1 CSV format.",
      input: exportInput,
      async run(input, context) {
        await requireStaff(context);
        const { getStorage } = await import("@tanstack/cms-core/server");
        const storage = await getStorage();
        const [
          allProducts,
          variants,
          categoryRows,
          tagRows,
          shippingClassRows,
          weightUnit,
          dimensionUnit,
        ] = await Promise.all([
          readAll(storage, productCollection.name),
          readAll(storage, productVariantCollection.name),
          readAll(storage, productCategoryCollection.name),
          readAll(storage, productTagCollection.name),
          readAll(storage, shippingClassCollection.name),
          loadStoreWeightUnit(storage),
          loadStoreDimensionUnit(storage),
        ]);
        let products = allProducts;
        if (input.skus) {
          const requested = new Set(input.skus);
          const matched = new Set<string>();
          const productIds = new Set<string>();
          for (const variant of variants) {
            const sku = typeof variant.doc.sku === "string" ? variant.doc.sku.trim() : "";
            if (!requested.has(sku)) {
              continue;
            }
            if (matched.has(sku)) {
              throw new CmsError("A requested product SKU is ambiguous.", "CONFLICT");
            }
            matched.add(sku);
            if (typeof variant.doc.product === "string") {
              productIds.add(variant.doc.product);
            }
          }
          for (const product of allProducts) {
            const sku = typeof product.doc.sku === "string" ? product.doc.sku.trim() : "";
            if (!requested.has(sku)) {
              continue;
            }
            if (matched.has(sku)) {
              throw new CmsError("A requested product SKU is ambiguous.", "CONFLICT");
            }
            matched.add(sku);
            productIds.add(product.id);
          }
          products = allProducts.filter((product) => productIds.has(product.id));
        }
        if (products.length > PRODUCT_CSV_MAX_ROWS) {
          throw new CmsError("Product CSV export exceeds the supported row limit.", "CONFLICT");
        }

        const categories = new Map<string, { name: string; parent?: string }>();
        for (const row of categoryRows) {
          const parsed = taxonomySchema.safeParse(row.doc);
          if (parsed.success) {
            categories.set(row.id, {
              name: parsed.data.name,
              ...(parsed.data.parent ? { parent: parsed.data.parent } : null),
            });
          }
        }
        const tags = new Map<string, string>();
        for (const row of tagRows) {
          const parsed = taxonomySchema.safeParse(row.doc);
          if (parsed.success) {
            tags.set(row.id, parsed.data.name);
          }
        }
        const shippingClasses = new Map<string, string>();
        for (const row of shippingClassRows) {
          const parsed = shippingClassSchema.safeParse(row.doc);
          if (parsed.success) {
            shippingClasses.set(row.id, parsed.data.name);
          }
        }
        const variantsByProduct = new Map<string, Array<Document>>();
        for (const variant of variants) {
          const productId = variant.doc.product;
          if (typeof productId !== "string") {
            continue;
          }
          const list = variantsByProduct.get(productId);
          if (list) {
            list.push(variant);
          } else {
            variantsByProduct.set(productId, [variant]);
          }
        }

        const skuCounts = new Map<string, number>();
        for (const variant of variants) {
          const sku = typeof variant.doc.sku === "string" ? variant.doc.sku.trim() : "";
          if (sku) {
            skuCounts.set(sku, (skuCounts.get(sku) ?? 0) + 1);
          }
        }
        for (const product of allProducts) {
          const sku = typeof product.doc.sku === "string" ? product.doc.sku.trim() : "";
          if (sku) {
            skuCounts.set(sku, (skuCounts.get(sku) ?? 0) + 1);
          }
        }
        const linkSkus = new Map<string, string>();
        for (const product of allProducts) {
          const variantsForProduct = variantsByProduct.get(product.id) ?? [];
          const sku = variantsForProduct[0]?.doc.sku;
          if (
            (product.doc.productType === undefined || product.doc.productType === "simple") &&
            variantsForProduct.length === 1 &&
            typeof sku === "string" &&
            sku === sku.trim() &&
            sku.length > 0 &&
            !/[\\,\r\n]/.test(sku) &&
            !/^id:/i.test(sku) &&
            !/^[=+\-@]/.test(sku) &&
            skuCounts.get(sku) === 1
          ) {
            linkSkus.set(product.id, sku);
          }
        }

        const recommendationSkus = new Map(linkSkus);
        for (const product of allProducts) {
          const sku = product.doc.sku;
          if (
            product.doc.productType === "variable" &&
            product.doc.published === true &&
            typeof sku === "string" &&
            sku === sku.trim() &&
            sku.length > 0 &&
            !/[\\,\r\n]/.test(sku) &&
            !/^id:/i.test(sku) &&
            !/^[=+\-@]/.test(sku) &&
            skuCounts.get(sku) === 1
          ) {
            recommendationSkus.set(product.id, sku);
          }
        }
        const rows: Array<{ productId: string; title: string; row: Record<string, string> }> = [];
        const unsupported: Array<CsvUnsupportedProduct> = [];
        const omissions: Array<CsvOmission> = [];
        for (const product of products) {
          const parsed = productSchema.safeParse(product.doc);
          const title = parsed.success ? parsed.data.title : product.id;
          const productType = parsed.success ? parsed.data.productType : "unknown";
          const reject = (reason: string) =>
            unsupported.push({ productId: product.id, title, productType, reason });
          if (!parsed.success) {
            reject("Product document does not match the supported export shape.");
            continue;
          }
          if (productType === "external" || productType === "grouped") {
            if (
              parsed.data.sku &&
              (parsed.data.sku !== parsed.data.sku.trim() || skuCounts.get(parsed.data.sku) !== 1)
            ) {
              reject("Product SKU is invalid or ambiguous.");
              continue;
            }
            try {
              if ((variantsByProduct.get(product.id) ?? []).length > 0) {
                throw new TypeError(
                  "External products with variants cannot be represented safely.",
                );
              }
              const result = nonVariantProductRow({
                product,
                doc: parsed.data,
                categories,
                tags,
                shippingClasses,
                linkSkus,
                recommendationSkus,
                weightUnit,
                dimensionUnit,
              });
              rows.push({ productId: product.id, title, row: result.row });
              omissions.push(...result.omissions);
            } catch (error) {
              reject(
                error instanceof Error
                  ? error.message
                  : "External product could not be exported safely.",
              );
            }
            continue;
          }
          if (productType !== "simple") {
            reject(
              "This export slice only supports simple products. Other product types are reported without a row.",
            );
            continue;
          }
          const productVariants = variantsByProduct.get(product.id) ?? [];
          if (productVariants.length !== 1) {
            reject(
              productVariants.length === 0
                ? "The product has no variant to supply a SKU, currency, and price."
                : "The product has multiple variants and cannot be represented as one simple-product row.",
            );
            continue;
          }
          const variant = productVariants[0];
          if (!variant) {
            reject("The product variant is unavailable.");
            continue;
          }
          const parsedVariant = variantSchema.safeParse(variant.doc);
          if (!parsedVariant.success) {
            reject("Variant document does not match the supported export shape.");
            continue;
          }
          try {
            const result = productRow({
              product,
              doc: parsed.data,
              variant,
              variantDoc: parsedVariant.data,
              categories,
              tags,
              shippingClasses,
              linkSkus,
              recommendationSkus,
              weightUnit,
              dimensionUnit,
            });
            rows.push({ productId: product.id, title, row: result.row });
            omissions.push(...result.omissions);
          } catch (error) {
            reject(
              error instanceof Error ? error.message : "Product data could not be exported safely.",
            );
          }
        }

        try {
          const productIds = rows.map(({ productId }) => productId);
          const exportedProductIds = new Set(productIds);
          const customMetaColumns = extensions.flatMap((extension) => extension.columns);
          for (const extension of extensions) {
            await extension.authorize({ context, action: "export" });
            const extensionResult = await extension.exportFields({
              productIds,
              storage,
              context,
            });
            for (const row of rows) {
              const fields = extensionResult.fieldsByProductId[row.productId];
              if (fields) {
                Object.assign(row.row, fields);
              }
            }
            for (const omission of extensionResult.omissions) {
              if (exportedProductIds.has(omission.productId)) {
                const title = rows.find((row) => row.productId === omission.productId)?.title;
                omissions.push({ ...omission, title: title ?? omission.productId });
              }
            }
          }
          return {
            csv: serializeProductCsv(
              rows.map(({ row }) => row),
              weightUnit,
              customMetaColumns,
              dimensionUnit,
            ),
            count: rows.length,
            bindings: rows.flatMap(({ productId }) => {
              const sku = linkSkus.get(productId);
              const variants = variantsByProduct.get(productId) ?? [];
              return sku && variants.length === 1
                ? [{ productId, variantId: variants[0].id, sku }]
                : [];
            }),
            unsupported,
            omissions,
            limitations: [
              "Product CSV import supports simple products only, matches by SKU, and ignores store-local WooCommerce ID values.",
              "Variable, subscription, digital, and bundle products are reported as unsupported. External products require a stable SKU for import. Grouped-product import remains unsupported.",
              "Product and variation attributes, nonnumeric GTIN formats, unregistered custom fields, and host-resolved media URLs are not available in TanCommerce core CSV output.",
              "The TanCommerce currency column preserves per-variant currencies and is ignored by WooCommerce core.",
            ],
          };
        } catch (error) {
          throw new CmsError(
            error instanceof Error
              ? `Product data cannot be exported safely as CSV: ${error.message}`
              : "Product data cannot be exported safely as CSV.",
            "CONFLICT",
          );
        }
      },
    }),
  ];
}
