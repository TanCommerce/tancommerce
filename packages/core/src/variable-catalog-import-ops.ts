import {
  normalizeProductCustoms,
  normalizeProductCustomsField,
  validateProductCustomsField,
} from "./product-customs.ts";
import type { ProductCustomsField } from "./product-customs.ts";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import type { CommerceProductCsvExtension } from "./types.ts";
import { STAFF_ROLES } from "./access.ts";
import {
  catalogCurrencies,
  productAttributeCollection,
  productAttributeTermCollection,
  productCategoryCollection,
  productTagCollection,
  productCollection,
  productVariantCollection,
  shippingClassCollection,
} from "./collections/index.ts";
import { loadPublishedTaxClassSlugs } from "./tax-classes.server.ts";
import { storeTimeZoneSchema } from "./sale-pricing.ts";
import { loadStoreTimeZone } from "./store-time-zone.ts";
import { posBarcodeSchema } from "./pos-barcode.ts";
import { isProductMediaPath, productMediaPaths } from "./product-media.ts";
import { normalizeProductMeasurements } from "./product-measurements.ts";
import { storeWeightUnitSchema } from "./weight-unit.ts";
import { storeDimensionUnitSchema } from "./dimension-unit.ts";
import { loadStoreWeightUnit } from "./shipping-weight.ts";
import { loadStoreDimensionUnit } from "./shipping-dimensions.ts";

const id = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const quantity = z.int().nonnegative().safe();
const text = z.string().max(20_000);
function customsValue(field: ProductCustomsField) {
  return z
    .string()
    .refine((value) => !validateProductCustomsField(field, value), "Invalid customs value.")
    .transform((value) => normalizeProductCustomsField(field, value))
    .optional();
}
const customsInput = {
  customsCommodityCode: customsValue("customsCommodityCode"),
  customsCountryOfOrigin: customsValue("customsCountryOfOrigin"),
  customsDescription: customsValue("customsDescription"),
};
const mediaPaths = z
  .array(z.string().refine(isProductMediaPath, "Use a public CMS media path."))
  .max(100)
  .refine((paths) => new Set(paths).size === paths.length, "Duplicate media paths.");
const taxonomyBindings = z
  .array(z.strictObject({ id, path: z.array(z.string().min(1).max(200)).min(1).max(32) }))
  .max(100)
  .refine(
    (rows) => new Set(rows.map((row) => row.id)).size === rows.length,
    "Duplicate taxonomy IDs.",
  );
const measurementValue = z.string().regex(/^(?:|\d{1,16}(?:\.\d{1,6})?)$/);
const measurements = z.strictObject({
  weight: measurementValue.optional(),
  length: measurementValue.optional(),
  width: measurementValue.optional(),
  height: measurementValue.optional(),
});
const measurementUnits = z.strictObject({
  weight: storeWeightUnitSchema.optional(),
  dimension: storeDimensionUnitSchema.optional(),
});
const shippingClassBinding = z.strictObject({ id, name: z.string().min(1).max(200) }).nullable();
const csvMeta = z.record(z.string().min(1).max(150), z.string().max(2000)).optional();
const variantInput = z
  .strictObject({
    ...customsInput,
    csvMeta,
    sourceId: z.int().positive().safe(),
    images: mediaPaths.max(1).optional(),
    measurements: measurements.optional(),
    shippingClass: shippingClassBinding.optional(),
    sku: z.string().trim().min(1).max(200),
    mpn: z.string().max(200).optional(),
    gtin: posBarcodeSchema.optional(),
    purchaseNote: z.string().max(2000).optional(),
    termIds: z.array(id).max(100),
    anyAttributeIds: z.array(id).max(100),
    menuOrder: z.int().nonnegative().safe(),
    published: z.boolean(),
    active: z.boolean(),
    currency: z.enum(catalogCurrencies),
    priceCents: quantity,
    salePriceCents: quantity.nullable(),
    saleStartsOn: z.iso.date().optional(),
    saleEndsOn: z.iso.date().optional(),
    trackInventory: z.boolean(),
    stockSource: z.literal("product").optional(),
    lowStockAmount: quantity.optional(),
    inventory: quantity,
    stockStatus: z.enum(["in_stock", "out_of_stock", "on_backorder"]),
    backorders: z.enum(["no", "notify", "allow"]),
    virtual: z.boolean(),
  })
  .refine(
    (value) =>
      (value.salePriceCents === null || value.salePriceCents < value.priceCents) &&
      (value.salePriceCents !== null || (!value.saleStartsOn && !value.saleEndsOn)) &&
      (!value.saleStartsOn || !value.saleEndsOn || value.saleStartsOn <= value.saleEndsOn) &&
      (value.trackInventory || value.backorders === "no") &&
      (!value.stockSource ||
        (!value.trackInventory && value.inventory === 0 && value.backorders === "no")),
    "Invalid sale price or backorder policy.",
  );
const productInput = z
  .strictObject({
    ...customsInput,
    csvMeta,
    sourceId: z.int().positive().safe(),
    images: mediaPaths.optional(),
    upsellSourceIds: z.array(z.int().positive().safe()).max(100).optional(),
    crossSellSourceIds: z.array(z.int().positive().safe()).max(100).optional(),
    categories: taxonomyBindings.optional(),
    tags: taxonomyBindings.refine((rows) => rows.every((row) => row.path.length === 1)).optional(),
    measurements: measurements.optional(),
    shippingClass: shippingClassBinding.optional(),
    title: z.string().trim().min(1).max(200),
    slug: z
      .string()
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
      .max(96),
    description: text,
    purchaseNote: z.string().max(2000).optional(),
    shortDescription: text.optional(),
    featured: z.boolean().optional(),
    sku: z.string().trim().min(1).max(200).optional(),
    mpn: z.string().max(200),
    published: z.boolean(),
    visibility: z.enum(["visible", "catalog", "search", "hidden"]),
    taxStatus: z.enum(["taxable", "shipping", "none"]),
    taxClass: z.string().max(100),
    reviewsEnabled: z.boolean(),
    soldIndividually: z.boolean(),
    menuOrder: quantity,
    lowStockAmount: quantity.optional(),
    sharedStock: z
      .strictObject({
        quantity,
        backorders: z.enum(["no", "notify", "allow"]),
      })
      .optional(),
    termIds: z.array(id).min(1).max(1000),
    defaultTermIds: z.array(id).max(100).optional(),
    attributeBindings: z
      .array(
        z.strictObject({
          attributeId: id,
          termIds: z.array(id).min(1).max(100),
        }),
      )
      .min(1)
      .max(100),
    descriptiveBindings: z
      .array(z.strictObject({ attributeId: id, termIds: z.array(id).min(1).max(100) }))
      .max(100)
      .optional(),
    variants: z.array(variantInput).min(1).max(500),
  })
  .refine(
    (product) =>
      Boolean(product.sharedStock) ===
      product.variants.some((variant) => variant.stockSource === "product"),
    "Shared stock must have at least one matching variation.",
  )
  .refine(
    (product) =>
      (product.descriptiveBindings ?? []).reduce((n, binding) => n + binding.termIds.length, 0) <=
      1000,
    "Use at most 1000 descriptive attribute values.",
  );
const inputSchema = z
  .strictObject({
    sourceKey: id,
    linkedProducts: z
      .array(
        z.strictObject({
          sourceId: z.int().positive().safe(),
          productId: id,
          sku: z.string().trim().min(1).max(200),
        }),
      )
      .max(1000)
      .optional(),
    saleTimeZone: storeTimeZoneSchema.optional(),
    measurementUnits: measurementUnits.optional(),
    products: z.array(productInput).min(1).max(100),
    apply: z.boolean().default(false),
  })
  .refine(
    (input) => input.products.reduce((count, product) => count + product.variants.length, 0) <= 500,
    "Import at most 500 variants per batch.",
  )
  .refine((input) => {
    const ids = new Set(input.products.map((product) => product.sourceId));
    const external = input.linkedProducts ?? [];
    const variantIds = new Set(
      input.products.flatMap((product) => product.variants.map((variant) => variant.sourceId)),
    );
    if (
      new Set(external.map((row) => row.sourceId)).size !== external.length ||
      new Set(external.map((row) => row.productId)).size !== external.length ||
      new Set(external.map((row) => row.sku)).size !== external.length ||
      external.some((row) => ids.has(row.sourceId) || variantIds.has(row.sourceId))
    ) {
      return false;
    }
    for (const row of external) {
      ids.add(row.sourceId);
    }
    return input.products.every((product) =>
      [product.upsellSourceIds, product.crossSellSourceIds].every(
        (links) =>
          !links ||
          (new Set(links).size === links.length &&
            links.every((id) => id !== product.sourceId && ids.has(id))),
      ),
    );
  }, "Recommendations must reference distinct mapped products.")
  .refine(
    (input) =>
      Boolean(input.saleTimeZone) ||
      !input.products.some((product) =>
        product.variants.some((variant) => variant.saleStartsOn || variant.saleEndsOn),
      ),
    "Scheduled sales require the source store time zone.",
  );

type ProductInput = z.infer<typeof productInput>;
type VariantInput = z.infer<typeof variantInput>;
type Document = Awaited<ReturnType<StorageOps["getDocument"]>>;

export function variableCatalogImportedId(sourceKey: string, kind: string, sourceId: number) {
  const digest = createHash("sha256")
    .update(JSON.stringify([sourceKey, kind, sourceId]))
    .digest("hex");
  return `${kind}-import-${digest}`;
}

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
      "Variable catalog import requires an authenticated CMS staff session.",
      "FORBIDDEN",
    );
  }
  const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
  for (const collection of [
    productCollection,
    productVariantCollection,
    productAttributeCollection,
    productAttributeTermCollection,
  ]) {
    assertCollectionAccess(session, collection.name, "read");
  }
  for (const collection of [productCategoryCollection, productTagCollection]) {
    assertCollectionAccess(session, collection.name, "read");
  }
  assertCollectionAccess(session, shippingClassCollection.name, "read");
  for (const collection of [productCollection, productVariantCollection]) {
    assertCollectionAccess(session, collection.name, "create");
    assertCollectionAccess(session, collection.name, "publish");
  }
  return { actor: session.user.id, session };
}

async function readCollection(storage: StorageOps, collection: string) {
  const rows: Array<NonNullable<Document>> = [];
  let offset = 0;
  while (true) {
    const page = await storage.queryDocuments({
      collections: [collection],
      publishedOnly: false,
      sort: { field: "id", dir: "asc" },
      limit: 100,
      offset,
    });
    rows.push(...page.items.filter((row) => !row.deletedAt));
    offset += page.items.length;
    if (!page.items.length || offset >= page.total) {
      return rows;
    }
    if (offset >= 20_000) {
      throw new CmsError("Catalog import lookup exceeds the supported limit.", "CONFLICT");
    }
  }
}

function mediaDocument(images: Array<string> | undefined) {
  return images
    ? { image: images[0] ?? "", galleryImages: images.slice(1).map((image) => ({ image })) }
    : {};
}

export function variableCatalogProductDocument(
  product: ProductInput,
  sourceKey?: string,
  linkedProducts: ReadonlyArray<{ sourceId: number; productId: string }> = [],
) {
  const links = (ids: Array<number>) => {
    if (!sourceKey) {
      throw new Error("A source key is required to resolve recommendations.");
    }
    return ids.map(
      (id) =>
        linkedProducts.find((row) => row.sourceId === id)?.productId ??
        variableCatalogImportedId(sourceKey, "product", id),
    );
  };
  return {
    ...normalizeProductCustoms(product),
    ...mediaDocument(product.images),
    ...(product.upsellSourceIds?.length ? { upsells: links(product.upsellSourceIds) } : null),
    ...(product.crossSellSourceIds?.length
      ? { crossSells: links(product.crossSellSourceIds) }
      : null),
    ...(product.categories ? { categories: product.categories.map((row) => row.id) } : null),
    ...(product.tags ? { tags: product.tags.map((row) => row.id) } : null),
    ...product.measurements,
    ...(product.shippingClass ? { shippingClass: product.shippingClass.id } : null),
    title: product.title,
    slug: product.slug,
    description: product.description,
    purchaseNote: product.purchaseNote ?? "",
    shortDescription: product.shortDescription ?? "",
    featured: product.featured ?? false,
    ...(product.sku ? { sku: product.sku } : null),
    mpn: product.mpn,
    published: product.published,
    productType: "variable",
    catalogVisibility: product.visibility,
    taxStatus: product.taxStatus,
    taxClass: product.taxClass,
    reviewsEnabled: product.reviewsEnabled,
    soldIndividually: product.soldIndividually,
    menuOrder: product.menuOrder,
    ...(product.lowStockAmount !== undefined
      ? { lowStockAmountOverride: { enabled: true, amount: product.lowStockAmount } }
      : null),
    ...(product.sharedStock
      ? {
          sharedStockEnabled: true,
          sharedStockQuantity: product.sharedStock.quantity,
          backorders: product.sharedStock.backorders,
        }
      : null),
    attributeTerms: [...product.termIds].sort(),
    ...(product.descriptiveBindings?.length
      ? {
          descriptiveAttributeTerms: product.descriptiveBindings.flatMap(
            (binding) => binding.termIds,
          ),
        }
      : null),
    ...(product.defaultTermIds?.length
      ? { defaultVariationTerms: [...product.defaultTermIds].sort() }
      : null),
  };
}

export function variableCatalogVariantDocument(variant: VariantInput, productId: string) {
  return {
    ...normalizeProductCustoms(variant),
    ...mediaDocument(variant.images),
    ...variant.measurements,
    ...(variant.shippingClass ? { shippingClass: variant.shippingClass.id } : null),
    product: productId,
    sku: variant.sku,
    ...(variant.mpn ? { mpn: variant.mpn } : null),
    ...(variant.gtin ? { gtin: variant.gtin } : null),
    ...(variant.purchaseNote ? { purchaseNote: variant.purchaseNote } : null),
    published: variant.published,
    isActive: variant.active,
    variationAttributeTerms: [...variant.termIds].sort(),
    variationAnyAttributes: [...variant.anyAttributeIds].sort(),
    variationMenuOrder: variant.menuOrder,
    currency: variant.currency,
    priceCents: variant.priceCents,
    salePriceEnabled: variant.salePriceCents !== null,
    salePriceCents: variant.salePriceCents === null ? "" : String(variant.salePriceCents),
    ...(variant.saleStartsOn ? { saleStartsOn: variant.saleStartsOn } : null),
    ...(variant.saleEndsOn ? { saleEndsOn: variant.saleEndsOn } : null),
    trackInventory: variant.trackInventory,
    ...(variant.stockSource ? { stockSource: variant.stockSource } : null),
    inventory: variant.inventory,
    stockStatus: variant.stockStatus,
    backorders: variant.backorders,
    ...(variant.lowStockAmount !== undefined
      ? { lowStockAmountOverrideEnabled: true, lowStockAmount: variant.lowStockAmount }
      : null),
    virtual: variant.virtual,
  };
}

function matches(
  document: NonNullable<Document>,
  expected:
    | ReturnType<typeof variableCatalogProductDocument>
    | ReturnType<typeof variableCatalogVariantDocument>,
) {
  return (
    !document.deletedAt &&
    document.doc._revision ===
      (("upsells" in expected && expected.upsells?.length) ||
      ("crossSells" in expected && expected.crossSells?.length)
        ? 2
        : 1) &&
    isDeepStrictEqual(document.doc.upsells ?? [], "upsells" in expected ? expected.upsells : []) &&
    isDeepStrictEqual(
      document.doc.crossSells ?? [],
      "crossSells" in expected ? expected.crossSells : [],
    ) &&
    (document.doc.shippingClass ?? "") === (expected.shippingClass ?? "") &&
    (["weight", "length", "width", "height"] as const).every(
      (field) => (document.doc[field] ?? "") === (expected[field] ?? ""),
    ) &&
    isDeepStrictEqual(
      productMediaPaths(document.doc.image, document.doc.galleryImages),
      productMediaPaths(expected.image, expected.galleryImages),
    ) &&
    (!("attributeTerms" in expected) ||
      (isDeepStrictEqual(document.doc.categories ?? [], expected.categories ?? []) &&
        isDeepStrictEqual(document.doc.tags ?? [], expected.tags ?? []))) &&
    (!("attributeTerms" in expected) ||
      "lowStockAmountOverride" in expected ||
      document.doc.lowStockAmountOverride === undefined ||
      (typeof document.doc.lowStockAmountOverride === "object" &&
        document.doc.lowStockAmountOverride !== null &&
        "enabled" in document.doc.lowStockAmountOverride &&
        document.doc.lowStockAmountOverride.enabled === false)) &&
    (!("product" in expected) ||
      "lowStockAmountOverrideEnabled" in expected ||
      document.doc.lowStockAmountOverrideEnabled === undefined ||
      document.doc.lowStockAmountOverrideEnabled === false) &&
    (!("product" in expected) ||
      (document.doc.purchaseNote ?? "") ===
        ("purchaseNote" in expected ? expected.purchaseNote : "")) &&
    (!("product" in expected) ||
      (document.doc.gtin ?? "") === ("gtin" in expected ? expected.gtin : "")) &&
    (!("product" in expected) ||
      ((document.doc.saleStartsOn ?? "") === (expected.saleStartsOn ?? "") &&
        (document.doc.saleEndsOn ?? "") === (expected.saleEndsOn ?? ""))) &&
    (!("attributeTerms" in expected) ||
      isDeepStrictEqual(
        document.doc.descriptiveAttributeTerms ?? [],
        expected.descriptiveAttributeTerms ?? [],
      )) &&
    (!("attributeTerms" in expected) ||
      ("sku" in expected ? document.doc.sku === expected.sku : !document.doc.sku)) &&
    (!("attributeTerms" in expected) ||
      isDeepStrictEqual(
        document.doc.defaultVariationTerms ?? [],
        expected.defaultVariationTerms ?? [],
      )) &&
    Object.entries(expected).every(([key, value]) =>
      isDeepStrictEqual(
        document.doc[key] ??
          (key === "shortDescription" ||
          key === "purchaseNote" ||
          key === "customsCommodityCode" ||
          key === "customsCountryOfOrigin" ||
          key === "customsDescription"
            ? ""
            : key === "featured"
              ? false
              : undefined),
        value,
      ),
    )
  );
}

function validateSelections(
  product: ProductInput,
  terms: Map<string, string>,
  attributes: Set<string>,
) {
  const assigned = new Set(product.termIds);
  if (assigned.size !== product.termIds.length) {
    return false;
  }
  const boundAttributes = new Set<string>();
  const boundTerms = new Set<string>();
  for (const binding of product.attributeBindings) {
    if (boundAttributes.has(binding.attributeId) || !attributes.has(binding.attributeId)) {
      return false;
    }
    boundAttributes.add(binding.attributeId);
    for (const term of binding.termIds) {
      if (boundTerms.has(term) || terms.get(term) !== binding.attributeId || !assigned.has(term)) {
        return false;
      }
      boundTerms.add(term);
    }
  }
  if (boundTerms.size !== assigned.size) {
    return false;
  }
  const descriptiveTerms = new Set<string>();
  for (const binding of product.descriptiveBindings ?? []) {
    if (boundAttributes.has(binding.attributeId) || !attributes.has(binding.attributeId)) {
      return false;
    }
    boundAttributes.add(binding.attributeId);
    for (const term of binding.termIds) {
      if (
        assigned.has(term) ||
        descriptiveTerms.has(term) ||
        terms.get(term) !== binding.attributeId
      ) {
        return false;
      }
      descriptiveTerms.add(term);
    }
  }
  const defaults = product.defaultTermIds ?? [];
  const defaultAttributes = new Set<string>();
  for (const term of defaults) {
    const attribute = terms.get(term);
    if (!assigned.has(term) || !attribute || defaultAttributes.has(attribute)) {
      return false;
    }
    defaultAttributes.add(attribute);
  }
  const groups = new Set<string>();
  for (const term of assigned) {
    const attribute = terms.get(term);
    if (!attribute || !attributes.has(attribute)) {
      return false;
    }
    groups.add(attribute);
  }
  const selections: Array<{ fixed: Set<string>; any: Set<string>; order: number }> = [];
  for (const variant of product.variants) {
    const fixed = new Set(variant.termIds);
    const any = new Set(variant.anyAttributeIds);
    if (
      fixed.size !== variant.termIds.length ||
      any.size !== variant.anyAttributeIds.length ||
      [...fixed].some((term) => !assigned.has(term)) ||
      [...any].some((attribute) => !groups.has(attribute))
    ) {
      return false;
    }
    for (const attribute of groups) {
      if (
        [...fixed].filter((term) => terms.get(term) === attribute).length +
          Number(any.has(attribute)) !==
        1
      ) {
        return false;
      }
    }
    if (variant.active && variant.published) {
      for (const other of selections) {
        const overlaps = [...groups].every(
          (attribute) =>
            any.has(attribute) ||
            other.any.has(attribute) ||
            [...fixed].some((term) => terms.get(term) === attribute && other.fixed.has(term)),
        );
        if (overlaps && other.order === variant.menuOrder) {
          return false;
        }
      }
      selections.push({ fixed, any, order: variant.menuOrder });
    }
  }
  return true;
}

function canonicalZone(zone: string) {
  return new Intl.DateTimeFormat("en-US", { timeZone: zone }).resolvedOptions().timeZone;
}

export function variableCatalogImportOps(
  extensions: ReadonlyArray<CommerceProductCsvExtension> = [],
) {
  return [
    defineOp({
      name: "tancommerceImportVariableCatalog",
      method: "POST",
      access: "content.publish",
      description:
        "Preview or create mapped variable products using existing published attribute values.",
      input: inputSchema,
      async run(input, context) {
        const staff = await requireStaff(context);
        const { commitDocument, getStorage } = await import("@tanstack/cms-core/server");
        const storage = await getStorage();
        if (
          storage.readOnly ||
          storage.transactionMode === "batch" ||
          storage.transactionMode === "composite"
        ) {
          throw new CmsError(
            "Variable catalog import requires atomic writable storage.",
            "NOT_CONFIGURED",
          );
        }
        return storage.transaction(async (tx) => {
          if (!tx.lockCollection) {
            throw new CmsError(
              "Variable catalog import requires collection locks.",
              "NOT_CONFIGURED",
            );
          }
          if (input.saleTimeZone) {
            const targetTimeZone = await loadStoreTimeZone(tx);
            if (canonicalZone(input.saleTimeZone) !== canonicalZone(targetTimeZone)) {
              throw new CmsError("Source and target sale time zones must match.", "CONFLICT");
            }
          }
          for (const collection of [
            productAttributeCollection,
            productAttributeTermCollection,
            ...(input.products.some((product) => product.categories !== undefined)
              ? [productCategoryCollection]
              : []),
            ...(input.products.some((product) => product.tags !== undefined)
              ? [productTagCollection]
              : []),
            ...(input.products.some(
              (product) =>
                product.shippingClass !== undefined ||
                product.variants.some((variant) => variant.shippingClass !== undefined),
            )
              ? [shippingClassCollection]
              : []),
            productCollection,
            productVariantCollection,
          ]) {
            await tx.lockCollection(collection.name);
          }
          const measurementInputs = input.products
            .flatMap((product) => [
              product.measurements,
              ...product.variants.map((variant) => variant.measurements),
            ])
            .filter((value) => value !== undefined);
          if (measurementInputs.length) {
            await tx.lockCollection("store_settings");
          }
          const targetUnits = {
            ...(measurementInputs.some((value) => Boolean(value.weight))
              ? { weight: await loadStoreWeightUnit(tx) }
              : null),
            ...(measurementInputs.some((value) =>
              Boolean(value.length || value.width || value.height),
            )
              ? { dimension: await loadStoreDimensionUnit(tx) }
              : null),
          };
          const hasShippingClasses = input.products.some(
            (product) =>
              product.shippingClass !== undefined ||
              product.variants.some((variant) => variant.shippingClass !== undefined),
          );
          const shippingRows = hasShippingClasses
            ? await readCollection(tx, shippingClassCollection.name)
            : [];
          const shippingClasses = new Map(shippingRows.map((row) => [row.id, row.doc] as const));
          const validShippingClass = (
            binding: z.infer<typeof shippingClassBinding> | undefined,
          ) => {
            if (!binding) {
              return true;
            }
            const row = shippingClasses.get(binding.id);
            return row?.published === true && row.name === binding.name;
          };
          const products = await readCollection(tx, productCollection.name);
          const variants = await readCollection(tx, productVariantCollection.name);
          for (const link of input.linkedProducts ?? []) {
            const target = products.find((row) => row.id === link.productId);
            const candidates = variants.filter((row) => row.doc.sku === link.sku);
            if (
              target?.doc.productType !== "simple" ||
              target.doc.published !== true ||
              candidates.length !== 1 ||
              candidates[0].doc.product !== link.productId ||
              candidates[0].doc.published !== true ||
              variants.filter((row) => row.doc.product === link.productId).length !== 1 ||
              products.some((row) => row.doc.sku === link.sku)
            ) {
              throw new CmsError("A reviewed simple recommendation target changed.", "CONFLICT");
            }
          }
          const attributeRows = await readCollection(tx, productAttributeCollection.name);
          const termRows = await readCollection(tx, productAttributeTermCollection.name);
          const categoryRows = input.products.some((product) => product.categories !== undefined)
            ? await readCollection(tx, productCategoryCollection.name)
            : [];
          const tagRows = input.products.some((product) => product.tags !== undefined)
            ? await readCollection(tx, productTagCollection.name)
            : [];
          const categories = new Map(categoryRows.map((row) => [row.id, row.doc]));
          const tags = new Map(tagRows.map((row) => [row.id, row.doc]));
          const validTaxonomy = (bindings: ProductInput["categories"], tag: boolean) =>
            (bindings ?? []).every(({ id, path }) => {
              let current: string | undefined = id;
              const seen = new Set<string>();
              for (let index = path.length - 1; index >= 0; index--) {
                if (!current || seen.has(current)) {
                  return false;
                }
                seen.add(current);
                const row = (tag ? tags : categories).get(current);
                if (row?.published !== true || row.name !== path[index]) {
                  return false;
                }
                current = typeof row.parent === "string" && row.parent ? row.parent : undefined;
              }
              return current === undefined;
            });
          const taxClasses = await loadPublishedTaxClassSlugs(tx);
          const attributes = new Set(
            attributeRows.filter((row) => row.doc.published === true).map((row) => row.id),
          );
          const terms = new Map(
            termRows.flatMap((row) =>
              row.doc.published === true && typeof row.doc.attribute === "string"
                ? [[row.id, row.doc.attribute] as const]
                : [],
            ),
          );
          const productIds = new Set<number>();
          const variantIds = new Set<number>();
          const slugs = new Set<string>();
          const skus = new Set<string>();
          const gtins = new Set<string>();
          const planned: Array<{
            id: string;
            doc: ReturnType<typeof variableCatalogProductDocument>;
            existing: boolean;
            entries: Array<{
              id: string;
              sourceId: number;
              doc: ReturnType<typeof variableCatalogVariantDocument>;
              existing: boolean;
            }>;
          }> = [];
          for (const sourceProduct of input.products) {
            const normalize = (value: typeof sourceProduct.measurements) => {
              if (!value) {
                return undefined;
              }
              const result = normalizeProductMeasurements(
                value,
                input.measurementUnits ?? {},
                targetUnits ?? {},
              );
              if (!result) {
                throw new CmsError(
                  "Product measurements require valid source and store units and representable values.",
                  "CONFLICT",
                );
              }
              return result;
            };
            const product = {
              ...sourceProduct,
              measurements: normalize(sourceProduct.measurements),
              variants: sourceProduct.variants.map((variant) => ({
                ...variant,
                measurements: normalize(variant.measurements),
              })),
            };
            if (
              productIds.has(product.sourceId) ||
              slugs.has(product.slug) ||
              (product.taxClass && !taxClasses.has(product.taxClass)) ||
              !validTaxonomy(product.categories, false) ||
              !validTaxonomy(product.tags, true) ||
              !validShippingClass(product.shippingClass) ||
              product.variants.some((variant) => !validShippingClass(variant.shippingClass)) ||
              !validateSelections(product, terms, attributes)
            ) {
              throw new CmsError("Invalid or ambiguous variable product mapping.", "CONFLICT");
            }
            productIds.add(product.sourceId);
            slugs.add(product.slug);
            const productId = variableCatalogImportedId(
              input.sourceKey,
              "product",
              product.sourceId,
            );
            const document = variableCatalogProductDocument(
              product,
              input.sourceKey,
              input.linkedProducts,
            );
            const existing = await tx.getDocument(productCollection.name, productId);
            if (
              (product.sku &&
                (skus.has(product.sku) ||
                  products.some((row) => row.id !== productId && row.doc.sku === product.sku) ||
                  variants.some((row) => row.doc.sku === product.sku))) ||
              (existing && !matches(existing, document)) ||
              products.some((row) => row.id !== productId && row.doc.slug === product.slug)
            ) {
              throw new CmsError("A product conflicts with the mapped catalog.", "CONFLICT");
            }
            if (product.sku) {
              skus.add(product.sku);
            }
            const entries = [];
            for (const variant of product.variants) {
              if (variantIds.has(variant.sourceId) || skus.has(variant.sku)) {
                throw new CmsError("Duplicate variant identity or SKU.", "CONFLICT");
              }
              variantIds.add(variant.sourceId);
              skus.add(variant.sku);
              const variantId = variableCatalogImportedId(
                input.sourceKey,
                "variant",
                variant.sourceId,
              );
              const variantDoc = variableCatalogVariantDocument(variant, productId);
              if (variant.gtin) {
                if (
                  gtins.has(variant.gtin) ||
                  variants.some((row) => row.id !== variantId && row.doc.gtin === variant.gtin)
                ) {
                  throw new CmsError("A variation GTIN is already in use.", "CONFLICT");
                }
                gtins.add(variant.gtin);
              }
              const prior = await tx.getDocument(productVariantCollection.name, variantId);
              if (
                (prior && !matches(prior, variantDoc)) ||
                products.some((row) => row.doc.sku === variant.sku) ||
                variants.some((row) => row.id !== variantId && row.doc.sku === variant.sku)
              ) {
                throw new CmsError("A variant conflicts with the mapped catalog.", "CONFLICT");
              }
              entries.push({
                id: variantId,
                sourceId: variant.sourceId,
                doc: variantDoc,
                existing: Boolean(prior),
              });
            }
            const expectedIds = new Set(entries.map((entry) => entry.id));
            if (
              variants.some((row) => row.doc.product === productId && !expectedIds.has(row.id)) ||
              (existing && entries.some((entry) => !entry.existing)) ||
              (!existing && entries.some((entry) => entry.existing))
            ) {
              throw new CmsError(
                "The imported product's variant set changed. Reconcile it before retrying.",
                "CONFLICT",
              );
            }
            planned.push({ id: productId, doc: document, existing: Boolean(existing), entries });
          }
          const plannedBySource = new Map(
            input.products.map((product, index) => [product.sourceId, planned[index]]),
          );
          for (const [index, product] of input.products.entries()) {
            if (
              planned[index].existing &&
              [...(product.upsellSourceIds ?? []), ...(product.crossSellSourceIds ?? [])].some(
                (id) => plannedBySource.has(id) && !plannedBySource.get(id)?.existing,
              )
            ) {
              throw new CmsError(
                "An imported recommendation target changed. Reconcile the catalog before retrying.",
                "CONFLICT",
              );
            }
          }
          const metadata = input.products.flatMap((product, index) => {
            const target = planned[index];
            return [
              ...(product.csvMeta
                ? [{ targetId: target.id, scope: "product" as const, fields: product.csvMeta }]
                : []),
              ...product.variants.flatMap((variant) => {
                const match = target.entries.find((entry) => entry.sourceId === variant.sourceId)!;
                return variant.csvMeta
                  ? [{ targetId: match.id, scope: "variant" as const, fields: variant.csvMeta }]
                  : [];
              }),
            ];
          });
          const columns = new Map<string, CommerceProductCsvExtension>();
          for (const extension of extensions) {
            for (const column of extension.columns) {
              if (columns.has(column)) {
                throw new CmsError("Duplicate product CSV metadata registration.", "INTERNAL");
              }
              columns.set(column, extension);
            }
          }
          for (const entry of metadata) {
            if (Object.keys(entry.fields).some((column) => !columns.has(column))) {
              throw new CmsError("A product CSV metadata extension is not configured.", "CONFLICT");
            }
          }
          const metadataImports: Array<{
            extension: CommerceProductCsvExtension;
            entry: (typeof metadata)[number];
            fields: Record<string, string>;
          }> = [];
          for (const extension of extensions) {
            const rows = metadata.flatMap((entry, index) => {
              const fields = Object.fromEntries(
                Object.entries(entry.fields).filter(
                  ([column]) => columns.get(column) === extension,
                ),
              );
              return Object.keys(fields).length ? [{ ...entry, row: index + 1, fields }] : [];
            });
            if (!rows.length) {
              continue;
            }
            await extension.authorize({ context, action: "import" });
            await extension.prepareImport({ transaction: tx, context });
            const issues = await extension.validateImportRows({
              rows: rows.map(({ targetId, scope, fields, row }) => ({
                row,
                productId: targetId,
                scope,
                fields,
              })),
              storage: tx,
              context,
            });
            if (issues.length) {
              throw new CmsError("Product CSV metadata is invalid.", "BAD_REQUEST", { issues });
            }
            for (const entry of rows) {
              metadataImports.push({ extension, entry, fields: entry.fields });
            }
          }
          const created = planned.filter((product) => !product.existing).length;
          if (input.apply) {
            const options = {
              actor: staff.actor,
              session: staff.session,
              ctx: context.access,
              expectedRevision: 0,
              expectedPendingVersion: 0,
              summary: "Imported mapped variable catalog.",
            };
            for (const product of planned) {
              if (product.existing) {
                continue;
              }
              // CMS relations require their target documents to exist, including cycles.
              const initial = { ...product.doc };
              delete initial.upsells;
              delete initial.crossSells;
              await commitDocument(productCollection.name, product.id, initial, options);
              for (const variant of product.entries) {
                await commitDocument(
                  productVariantCollection.name,
                  variant.id,
                  variant.doc,
                  options,
                );
              }
            }
            for (const product of planned) {
              if (
                product.existing ||
                (!product.doc.upsells?.length && !product.doc.crossSells?.length)
              ) {
                continue;
              }
              await commitDocument(productCollection.name, product.id, product.doc, {
                ...options,
                expectedRevision: 1,
                summary: "Linked imported variable catalog recommendations.",
              });
            }
            for (const { extension, entry, fields } of metadataImports) {
              await extension.importFields({
                productId: entry.targetId,
                scope: entry.scope,
                fields,
                transaction: tx,
                context,
              });
            }
          }
          return {
            status: input.apply ? ("imported" as const) : ("ready" as const),
            products: created,
            unchanged: planned.length - created,
            mappings: planned.map((product, index) => ({
              sourceId: input.products[index]?.sourceId,
              productId: product.id,
              variants: product.entries.map((variant) => ({
                sourceId: variant.sourceId,
                variantId: variant.id,
              })),
            })),
          };
        });
      },
    }),
  ];
}
