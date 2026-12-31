import { productCustomsCsvColumns } from "./product-customs.ts";
import { loadStoreTimeZone } from "./store-time-zone.ts";
import { loadStoreDimensionUnit } from "./shipping-dimensions.ts";
import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import type { IndexedDocumentRecord, StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import {
  catalogCurrencies,
  productCategoryCollection,
  productCollection,
  productTagCollection,
  productVariantCollection,
  shippingClassCollection,
  storeSettingsCollection,
  taxClassCollection,
} from "./collections/index.ts";
import { STAFF_ROLES } from "./access.ts";
import { loadStoreWeightUnit } from "./shipping-weight.ts";
import { loadPublishedTaxClassSlugs } from "./tax-classes.server.ts";
import type { ProductCsvImportIssue, ProductCsvImportRow } from "./product-csv-import.ts";
import { parseProductCsvImport } from "./product-csv-import.ts";
import { PRODUCT_CSV_MAX_BYTES, PRODUCT_CSV_MAX_ROWS } from "./product-csv.ts";
import type { CommerceProductCsvExtension } from "./types.ts";

const csvInput = z.strictObject({
  csv: z.string().min(1).max(PRODUCT_CSV_MAX_BYTES),
  defaultCurrency: z.enum(catalogCurrencies).optional(),
  updateExisting: z.boolean().default(false),
});
type Document = IndexedDocumentRecord;
type ProductDocument = Document["doc"];
type ImportCheck = Readonly<{
  rows: Array<ProductCsvImportRow>;
  errors: Array<ProductCsvImportIssue>;
  warnings: Array<ProductCsvImportIssue>;
  skipped: Set<string>;
  matches: Map<string, { product: Document; variant: Document }>;
  nonVariantMatches: Map<string, Document>;
}>;

async function requireStaff(context: CmsOpContext, write: boolean) {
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
      "Product CSV import requires an authenticated CMS staff session.",
      "FORBIDDEN",
    );
  }
  const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
  for (const collection of [
    productCollection,
    productVariantCollection,
    productCategoryCollection,
    productTagCollection,
    shippingClassCollection,
    storeSettingsCollection,
    taxClassCollection,
  ]) {
    assertCollectionAccess(session, collection.name, "read");
  }
  if (write) {
    for (const collection of [
      productCollection,
      productVariantCollection,
      productCategoryCollection,
      productTagCollection,
    ]) {
      assertCollectionAccess(session, collection.name, "create");
      assertCollectionAccess(session, collection.name, "publish");
    }
    for (const collection of [productCollection, productVariantCollection]) {
      assertCollectionAccess(session, collection.name, "update");
    }
  }
  return { actor: session.user.id, session };
}

function requireAtomicStorage(storage: {
  transactionMode?: "atomic" | "batch" | "composite";
  readOnly?: boolean;
}) {
  if (
    storage.readOnly ||
    storage.transactionMode === "batch" ||
    storage.transactionMode === "composite"
  ) {
    throw new CmsError(
      "Product CSV import requires writable storage with atomic transactions.",
      "NOT_CONFIGURED",
    );
  }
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
    if (items.length > PRODUCT_CSV_MAX_ROWS * 4) {
      throw new CmsError(
        "Product CSV import lookup exceeds the supported document limit.",
        "CONFLICT",
      );
    }
  }
  return items.filter((item) => !item.deletedAt);
}

function bySku(rows: Array<Document>) {
  const result = new Map<string, Array<Document>>();
  for (const row of rows) {
    const sku = typeof row.doc.sku === "string" ? row.doc.sku.trim() : "";
    if (!sku) {
      continue;
    }
    const matches = result.get(sku) ?? [];
    matches.push(row);
    result.set(sku, matches);
  }
  return result;
}

function slugFor(value: string) {
  const slug = value
    .normalize("NFKD")
    .replaceAll(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "");
  return slug || "term";
}

function categoryKey(parent: string | undefined, name: string) {
  return `${parent ?? ""}\u0000${name.trim().toLocaleLowerCase()}`;
}

function termName(record: Document) {
  return typeof record.doc.name === "string" ? record.doc.name.trim() : "";
}

function issue(row: number, field: string, message: string): ProductCsvImportIssue {
  return { row, field, message };
}

async function checkImport(
  csv: string,
  defaultCurrency: string | undefined,
  updateExisting: boolean,
  storage: StorageOps,
  extensions: ReadonlyArray<CommerceProductCsvExtension>,
  context: CmsOpContext,
  prepareExtensions = false,
): Promise<ImportCheck> {
  const [weightUnit, dimensionUnit] = await Promise.all([
    loadStoreWeightUnit(storage),
    loadStoreDimensionUnit(storage),
  ]);
  const customMetaColumns = extensions.flatMap((extension) => extension.columns);
  const parsed = parseProductCsvImport(
    csv,
    defaultCurrency,
    weightUnit,
    customMetaColumns,
    dimensionUnit,
  );
  if (parsed.errors.length > 0) {
    return {
      rows: [],
      errors: parsed.errors,
      warnings: [],
      skipped: new Set(),
      matches: new Map(),
      nonVariantMatches: new Map(),
    };
  }
  const saleTimeZone = parsed.rows.some((row) => row.saleTimeZone)
    ? await loadStoreTimeZone(storage)
    : undefined;
  const [productRows, variantRows, shippingClassRows, taxClasses] = await Promise.all([
    readAll(storage, productCollection.name),
    readAll(storage, productVariantCollection.name),
    readAll(storage, shippingClassCollection.name),
    loadPublishedTaxClassSlugs(storage),
  ]);
  const categoryRows = parsed.rows.some((row) => row.categories?.length)
    ? await readAll(storage, productCategoryCollection.name)
    : [];
  const categoriesByKey = new Map<string, Array<Document>>();
  for (const category of categoryRows) {
    const parent = typeof category.doc.parent === "string" ? category.doc.parent : undefined;
    const key = categoryKey(parent, termName(category));
    categoriesByKey.set(key, [...(categoriesByKey.get(key) ?? []), category]);
  }
  const tagRows = parsed.rows.some((row) => row.tags?.length)
    ? await readAll(storage, productTagCollection.name)
    : [];
  const tagsByName = new Map<string, Array<Document>>();
  for (const tag of tagRows) {
    const key = termName(tag).toLocaleLowerCase();
    tagsByName.set(key, [...(tagsByName.get(key) ?? []), tag]);
  }
  const products = new Map(productRows.map((row) => [row.id, row]));
  const productIdsBySlug = new Map<string, Set<string>>();
  for (const product of productRows) {
    if (typeof product.doc.slug === "string" && product.doc.slug) {
      const ids = productIdsBySlug.get(product.doc.slug) ?? new Set<string>();
      ids.add(product.id);
      productIdsBySlug.set(product.doc.slug, ids);
    }
  }
  const variantsByProduct = new Map<string, Array<Document>>();
  for (const variant of variantRows) {
    const productId = typeof variant.doc.product === "string" ? variant.doc.product : "";
    if (!productId) {
      continue;
    }
    const variants = variantsByProduct.get(productId) ?? [];
    variants.push(variant);
    variantsByProduct.set(productId, variants);
  }
  const skuIndex = bySku(variantRows);
  const parentSkuIndex = bySku(productRows);
  const parentSkus = new Set(
    productRows.flatMap((row) =>
      typeof row.doc.sku === "string" && row.doc.sku.trim() ? [row.doc.sku.trim()] : [],
    ),
  );
  const shippingClasses = new Map<string, Array<Document>>();
  for (const row of shippingClassRows) {
    const key = termName(row).toLocaleLowerCase();
    shippingClasses.set(key, [...(shippingClasses.get(key) ?? []), row]);
  }
  const errors: Array<ProductCsvImportIssue> = [];
  const warnings: Array<ProductCsvImportIssue> = [];
  const skipped = new Set<string>();
  const matches = new Map<string, { product: Document; variant: Document }>();
  const nonVariantMatches = new Map<string, Document>();

  for (const row of parsed.rows) {
    if (row.saleTimeZone && row.saleTimeZone !== saleTimeZone) {
      errors.push(
        issue(
          row.row,
          "TanCommerce sale time zone",
          "The source sale time zone must match the target store time zone.",
        ),
      );
    }
    for (const name of row.tags ?? []) {
      const matches = tagsByName.get(name.toLocaleLowerCase()) ?? [];
      if (matches.length > 1 || (matches[0] && !matches[0].published)) {
        errors.push(issue(row.row, "Tags", "A tag is ambiguous or unpublished."));
      }
    }
    for (const path of row.categories ?? []) {
      let parent: string | undefined;
      for (const name of path) {
        const matches = categoriesByKey.get(categoryKey(parent, name)) ?? [];
        if (matches.length > 1 || (matches[0] && !matches[0].published)) {
          errors.push(issue(row.row, "Categories", "A category path is ambiguous or unpublished."));
          break;
        }
        if (!matches[0]) {
          break;
        }
        parent = matches[0].id;
      }
    }
    if (row.taxClass && !taxClasses.has(row.taxClass)) {
      errors.push(
        issue(
          row.row,
          "Tax class",
          "The referenced tax class is not configured and published in this store.",
        ),
      );
    }
    if (row.shippingClass) {
      const matches = shippingClasses.get(row.shippingClass.toLocaleLowerCase()) ?? [];
      if (matches.length !== 1 || !matches[0]?.published) {
        errors.push(
          issue(
            row.row,
            "Shipping class",
            "The shipping class must identify one published class in this store. CSV import will not create shipping rules.",
          ),
        );
      }
    }
    for (const name of row.tags ?? []) {
      if (name.length === 0) {
        errors.push(issue(row.row, "Tags", "Tag names must not be empty."));
      }
    }
    if (row.productType !== "simple") {
      const parents = productRows.filter((product) => product.doc.sku === row.sku);
      const variants = skuIndex.get(row.sku) ?? [];
      const parent = parents[0];
      if (
        row.slug &&
        productIdsBySlug.has(row.slug) &&
        [...(productIdsBySlug.get(row.slug) ?? [])].some((id) => id !== parent?.id)
      ) {
        errors.push(
          issue(row.row, "TanCommerce slug", "This slug belongs to another stored product."),
        );
      }
      if (
        parent &&
        !row.present.includes("Sale price") &&
        parent.doc.externalSalePriceEnabled === true &&
        (!row.externalPriceEnabled ||
          typeof parent.doc.externalSalePriceCents !== "string" ||
          Number(parent.doc.externalSalePriceCents) >= row.regularPriceCents)
      ) {
        errors.push(
          issue(
            row.row,
            "Sale price",
            "Supply a valid sale price or clear it when changing the display price.",
          ),
        );
      }
      if (
        parents.length > 1 ||
        variants.length ||
        (parent &&
          (parent.doc.productType !== row.productType ||
            (variantsByProduct.get(parent.id)?.length ?? 0) > 0))
      ) {
        errors.push(
          issue(row.row, "SKU", "SKU must identify one matching product without variants."),
        );
      } else if (parent && !updateExisting) {
        skipped.add(row.sku);
      } else if (parent) {
        nonVariantMatches.set(row.sku, parent);
      }
      for (const childSku of row.groupedProducts ?? []) {
        const incoming = parsed.rows.find((candidate) => candidate.sku === childSku);
        if (incoming && incoming.productType !== "simple") {
          errors.push(
            issue(row.row, "Grouped products", "Grouped children must be simple products."),
          );
        }
      }
      continue;
    }
    if (parentSkus.has(row.sku)) {
      errors.push(issue(row.row, "SKU", "This SKU belongs to a variable parent product."));
      continue;
    }
    const skuMatches = skuIndex.get(row.sku) ?? [];
    if (skuMatches.length > 1) {
      errors.push(
        issue(row.row, "SKU", "This SKU is already assigned to more than one stored variant."),
      );
      continue;
    }
    const existingVariant = skuMatches[0];
    const existingProductId =
      typeof existingVariant?.doc.product === "string" ? existingVariant.doc.product : undefined;
    if (row.slug && (!existingVariant || updateExisting)) {
      const collisions = productIdsBySlug.get(row.slug);
      if (collisions && [...collisions].some((id) => id !== existingProductId)) {
        errors.push(
          issue(row.row, "TanCommerce slug", "This slug belongs to another stored product."),
        );
      }
    }
    if (!existingVariant) {
      continue;
    }
    if (!updateExisting) {
      skipped.add(row.sku);
      continue;
    }
    const productId =
      typeof existingVariant.doc.product === "string" ? existingVariant.doc.product : "";
    const existingProduct = products.get(productId);
    const productVariants = variantsByProduct.get(productId) ?? [];
    if (
      !existingProduct ||
      existingProduct.doc.productType !== "simple" ||
      productVariants.length !== 1 ||
      productVariants[0]?.id !== existingVariant.id
    ) {
      errors.push(
        issue(
          row.row,
          "SKU",
          "SKU updates are limited to the sole variant of an existing simple product.",
        ),
      );
      continue;
    }
    matches.set(row.sku, { product: existingProduct, variant: existingVariant });
  }

  const incomingSkus = new Set(parsed.rows.map((row) => row.sku));
  const rows = parsed.rows.map((row) => {
    if (skipped.has(row.sku)) {
      return row;
    }
    const resolved = { ...row };
    for (const [field, key] of [
      ["Upsells", "upsells"],
      ["Cross-sells", "crossSells"],
    ] as const) {
      const links = row[key];
      if (!links) {
        continue;
      }
      let missing: string | undefined;
      for (const sku of links) {
        const candidates = skuIndex.get(sku) ?? [];
        const productId = candidates[0]?.doc.product;
        const product = typeof productId === "string" ? products.get(productId) : undefined;
        if (candidates.length === 0 && incomingSkus.has(sku)) {
          if (parsed.rows.find((candidate) => candidate.sku === sku)?.productType === "simple") {
            continue;
          }
          errors.push(issue(row.row, field, `Linked SKU "${sku}" must identify a simple product.`));
          continue;
        }
        const parents = parentSkuIndex.get(sku) ?? [];
        if (
          candidates.length === 0 &&
          parents.length === 1 &&
          parents[0].doc.productType === "variable" &&
          parents[0].doc.published === true
        ) {
          continue;
        }
        if (candidates.length === 0 && !parentSkus.has(sku)) {
          missing ??= sku;
          continue;
        }
        if (
          candidates.length !== 1 ||
          parents.length > 0 ||
          !product ||
          (product.doc.productType !== undefined && product.doc.productType !== "simple") ||
          (variantsByProduct.get(product.id)?.length ?? 0) !== 1
        ) {
          errors.push(
            issue(
              row.row,
              field,
              `Linked SKU "${sku}" must identify one simple product or published variable parent in the store or import file.`,
            ),
          );
        }
      }
      if (missing !== undefined) {
        warnings.push(
          issue(
            row.row,
            field,
            `Skipped this field because no product was found with SKU "${missing}".`,
          ),
        );
        delete resolved[key];
      }
    }
    for (const sku of row.groupedProducts ?? []) {
      const incoming = parsed.rows.find((candidate) => candidate.sku === sku);
      const candidates = skuIndex.get(sku) ?? [];
      const productId = candidates[0]?.doc.product;
      const product = typeof productId === "string" ? products.get(productId) : undefined;
      if (incoming && !candidates.length && incoming.productType === "simple") {
        continue;
      }
      if (
        candidates.length !== 1 ||
        !product ||
        product.doc.productType !== "simple" ||
        (variantsByProduct.get(product.id)?.length ?? 0) !== 1
      ) {
        errors.push(
          issue(
            row.row,
            "Grouped products",
            `Child SKU "${sku}" must identify one simple product.`,
          ),
        );
      }
    }
    return resolved;
  });

  for (const extension of extensions) {
    const extensionRows = parsed.rows.flatMap((row) => {
      const fields = extensionFieldsForRow(row, extension);
      if (!fields || skipped.has(row.sku)) {
        return [];
      }
      const match = matches.get(row.sku);
      return [
        {
          row: row.row,
          ...(updateExisting && match ? { productId: match.product.id } : null),
          fields,
        },
      ];
    });
    if (extensionRows.length === 0) {
      continue;
    }
    await extension.authorize({ context, action: "import" });
    if (prepareExtensions) {
      await extension.prepareImport({ transaction: storage, context });
    }
    const issues = await extension.validateImportRows({
      rows: extensionRows,
      storage,
      context,
    });
    errors.push(...issues.map((entry) => issue(entry.row, entry.field, entry.message)));
  }

  if (errors.length > 0) {
    return { rows: [], errors, warnings, skipped, matches, nonVariantMatches };
  }
  return { rows, errors, warnings, skipped, matches, nonVariantMatches };
}

function extensionFieldsForRow(
  row: ProductCsvImportRow,
  extension: CommerceProductCsvExtension,
): Readonly<Record<string, string>> | undefined {
  const customMeta = row.customMeta;
  if (!customMeta) {
    return undefined;
  }
  const fields = Object.fromEntries(
    extension.columns.flatMap((column) =>
      Object.hasOwn(customMeta, column) ? [[column, customMeta[column] ?? ""]] : [],
    ),
  );
  return Object.keys(fields).length > 0 ? fields : undefined;
}

async function importExtensionFields(input: {
  row: ProductCsvImportRow;
  productId: string;
  extensions: ReadonlyArray<CommerceProductCsvExtension>;
  transaction: StorageOps;
  context: CmsOpContext;
}) {
  for (const extension of input.extensions) {
    const fields = extensionFieldsForRow(input.row, extension);
    if (fields) {
      await extension.importFields({
        productId: input.productId,
        fields,
        transaction: input.transaction,
        context: input.context,
      });
    }
  }
}

async function ensureCategoryPath(
  path: ReadonlyArray<string>,
  categoryMap: Map<string, string>,
  staff: Awaited<ReturnType<typeof requireStaff>>,
  context: CmsOpContext,
) {
  const { commitDocument } = await import("@tanstack/cms-core/server");
  let parent: string | undefined;
  for (const name of path) {
    const key = categoryKey(parent, name);
    let id = categoryMap.get(key);
    if (!id) {
      id = `product-category-${crypto.randomUUID()}`;
      await commitDocument(
        productCategoryCollection.name,
        id,
        {
          name,
          slug: slugFor(name),
          ...(parent ? { parent } : null),
          published: true,
        },
        {
          actor: staff.actor,
          session: staff.session,
          ctx: context.access,
          expectedRevision: 0,
          expectedPendingVersion: 0,
          summary: `Created product category "${name}" from CSV import.`,
        },
      );
      categoryMap.set(key, id);
    }
    parent = id;
  }
  if (!parent) {
    throw new CmsError("Category path is empty.", "CONFLICT");
  }
  return parent;
}

async function ensureTag(
  name: string,
  tagMap: Map<string, string>,
  staff: Awaited<ReturnType<typeof requireStaff>>,
  context: CmsOpContext,
) {
  const key = name.trim().toLocaleLowerCase();
  let id = tagMap.get(key);
  if (!id) {
    id = `product-tag-${crypto.randomUUID()}`;
    const { commitDocument } = await import("@tanstack/cms-core/server");
    await commitDocument(
      productTagCollection.name,
      id,
      {
        name: name.trim(),
        slug: slugFor(name),
        published: true,
      },
      {
        actor: staff.actor,
        session: staff.session,
        ctx: context.access,
        expectedRevision: 0,
        expectedPendingVersion: 0,
        summary: `Created product tag "${name.trim()}" from CSV import.`,
      },
    );
    tagMap.set(key, id);
  }
  return id;
}

function shippingClassId(name: string, rows: Array<Document>) {
  return rows.find((row) => termName(row).toLocaleLowerCase() === name.toLocaleLowerCase())?.id;
}

function mergeExistingProduct(
  row: ProductCsvImportRow,
  existing: Document,
  categoryIds: Array<string>,
  tagIds: Array<string>,
  classId?: string,
): ProductDocument {
  const doc: ProductDocument = { ...existing.doc, title: row.name, published: row.published };
  const present = new Set(row.present);
  if (row.slug) {
    doc.slug = row.slug;
  }
  if (present.has("MPN")) {
    doc.mpn = row.mpn;
  }
  if (present.has("Type")) {
    doc.productType = row.productType;
    doc.virtual = row.virtual;
  }
  if (present.has("Description")) {
    doc.description = row.description ?? "";
  }
  if (present.has("Purchase note")) {
    doc.purchaseNote = row.purchaseNote ?? "";
  }
  for (const [column, field] of Object.entries(productCustomsCsvColumns)) {
    if (present.has(column)) {
      doc[field] = row[field] ?? "";
    }
  }
  if (present.has("Short description")) {
    doc.shortDescription = row.shortDescription ?? "";
  }
  if (present.has("Is featured?") && row.featured !== undefined) {
    doc.featured = row.featured;
  }
  if (present.has("Visibility in catalog") && row.catalogVisibility) {
    doc.catalogVisibility = row.catalogVisibility;
  }
  if (present.has("Tax status") && row.taxStatus) {
    doc.taxStatus = row.taxStatus;
  }
  if (present.has("Tax class")) {
    doc.taxClass = row.taxClass ?? "";
  }
  if (present.has("Categories")) {
    doc.categories = categoryIds;
  }
  if (present.has("Tags")) {
    doc.tags = tagIds;
  }
  if (present.has("Images") && row.images) {
    doc.image = row.images[0] ?? "";
    doc.galleryImages = row.images.slice(1).map((image) => ({ image }));
  }
  if (present.has("Shipping class")) {
    if (classId) {
      doc.shippingClass = classId;
    } else {
      delete doc.shippingClass;
    }
  }
  if (present.has("Position") && row.menuOrder !== undefined) {
    doc.menuOrder = row.menuOrder;
  }
  if (present.has("Cost of goods")) {
    doc.costCents = row.costCents ?? 0;
  }
  if (present.has("Sold individually?") && row.soldIndividually !== undefined) {
    doc.soldIndividually = row.soldIndividually;
  }
  if (present.has("Allow customer reviews?") && row.reviewsEnabled !== undefined) {
    doc.reviewsEnabled = row.reviewsEnabled;
  }
  if (present.has("Backorders allowed?") && row.backorders) {
    doc.backorders = row.backorders;
  }
  if (present.has("Low stock amount")) {
    doc.lowStockAmountOverride = { enabled: false, amount: 0 };
  }
  if (row.dimensions) {
    Object.assign(doc, row.dimensions);
  }
  if (
    present.has("Weight (kg)") ||
    present.has("Weight (g)") ||
    present.has("Weight (lbs)") ||
    present.has("Weight (oz)")
  ) {
    doc.weight = row.weight ?? "";
  }
  return doc;
}

function mergeExistingVariant(
  row: ProductCsvImportRow,
  existing: Document,
  productId: string,
): ProductDocument {
  const doc: ProductDocument = {
    ...existing.doc,
    product: productId,
    sku: row.sku,
    published: row.published,
  };
  const present = new Set(row.present);
  if (present.has("GTIN, UPC, EAN, or ISBN")) {
    doc.gtin = row.gtin ?? "";
  }
  if (present.has("Type")) {
    doc.virtual = row.virtual;
  }
  if (present.has("Cost of goods")) {
    doc.costOverrideEnabled = false;
    doc.costCents = 0;
  }
  doc.priceCents = row.regularPriceCents;
  doc.currency = row.currency;
  if (present.has("Sale price")) {
    doc.salePriceEnabled = row.salePriceEnabled;
    doc.salePriceCents = row.salePriceCents;
  }
  if (present.has("Date sale price starts")) {
    doc.saleStartsOn = row.saleStartsOn ?? "";
  }
  if (present.has("Date sale price ends")) {
    doc.saleEndsOn = row.saleEndsOn ?? "";
  }
  if (present.has("Stock")) {
    doc.trackInventory = row.trackInventory ?? false;
    doc.inventory = row.inventory ?? 0;
  }
  if (present.has("In stock?") && row.stockStatus) {
    doc.stockStatus = row.stockStatus;
  }
  if (present.has("Backorders allowed?")) {
    doc.backorders = "inherit";
  }
  if (present.has("Low stock amount")) {
    doc.lowStockAmountOverrideEnabled = row.lowStockAmount !== undefined;
    doc.lowStockAmount = row.lowStockAmount ?? 0;
  }
  if (
    present.has("Weight (kg)") ||
    present.has("Weight (g)") ||
    present.has("Weight (lbs)") ||
    present.has("Weight (oz)")
  ) {
    doc.weight = "";
  }
  return doc;
}

function newProduct(
  row: ProductCsvImportRow,
  categories: Array<string>,
  tags: Array<string>,
  classId?: string,
): ProductDocument {
  return {
    title: row.name,
    ...(row.slug ? { slug: row.slug } : null),
    mpn: row.mpn,
    productType: row.productType,
    ...(row.productType !== "simple" ? { sku: row.sku } : null),
    published: row.published,
    catalogVisibility: row.catalogVisibility ?? "visible",
    description: row.description ?? "",
    purchaseNote: row.purchaseNote ?? "",
    customsCommodityCode: row.customsCommodityCode ?? "",
    customsCountryOfOrigin: row.customsCountryOfOrigin ?? "",
    customsDescription: row.customsDescription ?? "",
    shortDescription: row.shortDescription ?? "",
    featured: row.featured ?? false,
    categories,
    tags,
    brands: [],
    ...(row.images
      ? {
          image: row.images[0] ?? "",
          galleryImages: row.images.slice(1).map((image) => ({ image })),
        }
      : null),
    reviewsEnabled: row.reviewsEnabled ?? true,
    soldIndividually: row.soldIndividually ?? false,
    virtual: row.virtual,
    backorders: row.backorders ?? "no",
    lowStockAmountOverride: { enabled: false, amount: 0 },
    taxStatus: row.taxStatus ?? "taxable",
    taxClass: row.taxClass ?? "",
    ...(classId ? { shippingClass: classId } : null),
    weight: row.weight ?? "",
    ...row.dimensions,
    menuOrder: row.menuOrder ?? 0,
    costCents: row.costCents ?? 0,
  };
}

function applyNonVariantFields(doc: ProductDocument, row: ProductCsvImportRow) {
  const present = new Set(row.present);
  doc.productType = row.productType;
  doc.sku = row.sku;
  if (row.productType === "grouped") {
    return doc;
  }
  if (present.has("External URL")) {
    doc.externalUrl = row.externalUrl ?? "";
  }
  if (present.has("Button text")) {
    doc.externalButtonText = row.externalButtonText ?? "";
  }
  if (!row.externalPriceEnabled) {
    doc.externalSalePriceEnabled = false;
    doc.externalSalePriceCents = "";
    doc.externalSaleStartsOn = "";
    doc.externalSaleEndsOn = "";
  }
  doc.externalPriceEnabled = row.externalPriceEnabled ?? false;
  doc.externalPriceCents = row.regularPriceCents;
  doc.externalCurrency = row.externalPriceEnabled ? row.currency : "";
  if (present.has("Sale price")) {
    doc.externalSalePriceEnabled = row.salePriceEnabled;
    doc.externalSalePriceCents = row.salePriceCents;
  }
  if (present.has("Date sale price starts")) {
    doc.externalSaleStartsOn = row.saleStartsOn ?? "";
  }
  if (present.has("Date sale price ends")) {
    doc.externalSaleEndsOn = row.saleEndsOn ?? "";
  }
  return doc;
}

function newVariant(row: ProductCsvImportRow, productId: string): ProductDocument {
  return {
    product: productId,
    sku: row.sku,
    gtin: row.gtin ?? "",
    virtual: row.virtual,
    downloadFiles: [],
    downloadLimit: 0,
    downloadExpiryDays: 0,
    priceCents: row.regularPriceCents,
    costOverrideEnabled: false,
    costCents: 0,
    salePriceEnabled: row.salePriceEnabled,
    salePriceCents: row.salePriceCents,
    ...(row.saleStartsOn ? { saleStartsOn: row.saleStartsOn } : null),
    ...(row.saleEndsOn ? { saleEndsOn: row.saleEndsOn } : null),
    currency: row.currency,
    trackInventory: row.trackInventory ?? false,
    stockStatus: row.stockStatus ?? "in_stock",
    backorders: "inherit",
    lowStockAmountOverrideEnabled: row.lowStockAmount !== undefined,
    lowStockAmount: row.lowStockAmount ?? 0,
    inventory: row.inventory ?? 0,
    isActive: true,
    weight: "",
    published: row.published,
  };
}

function weightColumnPresent(row: ProductCsvImportRow) {
  return row.present.some((column) => /^Weight \((kg|g|lbs|oz)\)$/.test(column));
}

export function productCsvImportOps(extensions: ReadonlyArray<CommerceProductCsvExtension> = []) {
  return [
    defineOp({
      name: "tancommercePreviewProductsCsvImport",
      method: "POST",
      access: "content.publish",
      description:
        "Validate a WooCommerce 11.4.1 product CSV before importing supported simple products.",
      input: csvInput,
      async run(input, context) {
        await requireStaff(context, false);
        const { getStorage } = await import("@tanstack/cms-core/server");
        const storage = await getStorage();
        const checked = await checkImport(
          input.csv,
          input.defaultCurrency,
          input.updateExisting,
          storage,
          extensions,
          context,
        );
        return checked.errors.length > 0
          ? {
              status: "invalid" as const,
              count: 0,
              existing: 0,
              errors: checked.errors,
              warnings: checked.warnings,
            }
          : {
              status: "ready" as const,
              count: checked.rows.length,
              existing: checked.skipped.size + checked.matches.size,
              errors: [],
              warnings: checked.warnings,
            };
      },
    }),
    defineOp({
      name: "tancommerceImportProductsCsv",
      method: "POST",
      access: "content.publish",
      description:
        "Import supported WooCommerce 11.4.1 simple product rows with SKU-only matching and atomic CMS writes.",
      input: csvInput,
      async run(input, context) {
        const staff = await requireStaff(context, true);
        const { commitDocument, getStorage } = await import("@tanstack/cms-core/server");
        const storage = await getStorage();
        requireAtomicStorage(storage);
        return storage.transaction(async (transaction) => {
          const checked = await checkImport(
            input.csv,
            input.defaultCurrency,
            input.updateExisting,
            transaction,
            extensions,
            context,
            true,
          );
          if (checked.errors.length > 0) {
            return {
              status: "invalid" as const,
              imported: 0,
              updated: 0,
              skipped: 0,
              errors: checked.errors,
              warnings: checked.warnings,
            };
          }
          const [categoryRows, tagRows, shippingRows] = await Promise.all([
            readAll(transaction, productCategoryCollection.name),
            readAll(transaction, productTagCollection.name),
            readAll(transaction, shippingClassCollection.name),
          ]);
          const categoryMap = new Map<string, string>();
          for (const row of categoryRows) {
            const parent = typeof row.doc.parent === "string" ? row.doc.parent : undefined;
            categoryMap.set(categoryKey(parent, termName(row)), row.id);
          }
          const tagMap = new Map(tagRows.map((row) => [termName(row).toLocaleLowerCase(), row.id]));
          let imported = 0;
          let updated = 0;
          const importedIds = new Map<string, string>();
          for (const row of checked.rows) {
            if (checked.skipped.has(row.sku)) {
              continue;
            }
            const existing = checked.matches.get(row.sku);
            const existingExternal = checked.nonVariantMatches.get(row.sku);
            const existingProduct = existing?.product ?? existingExternal;
            const categories = new Array<string>();
            if ((!existing && !existingExternal) || row.present.includes("Categories")) {
              for (const path of row.categories ?? []) {
                categories.push(await ensureCategoryPath(path, categoryMap, staff, context));
              }
            } else if (Array.isArray(existingProduct?.doc.categories)) {
              categories.push(
                ...existingProduct?.doc.categories.filter(
                  (id): id is string => typeof id === "string",
                ),
              );
            }
            const tags = new Array<string>();
            if ((!existing && !existingExternal) || row.present.includes("Tags")) {
              for (const name of row.tags ?? []) {
                tags.push(await ensureTag(name, tagMap, staff, context));
              }
            } else if (Array.isArray(existingProduct?.doc.tags)) {
              tags.push(
                ...existingProduct?.doc.tags.filter((id): id is string => typeof id === "string"),
              );
            }
            const classId = row.shippingClass
              ? shippingClassId(row.shippingClass, shippingRows)
              : undefined;
            if (row.productType !== "simple") {
              const id = existingExternal?.id ?? `product-${crypto.randomUUID()}`;
              const doc = applyNonVariantFields(
                existingExternal
                  ? mergeExistingProduct(row, existingExternal, categories, tags, classId)
                  : newProduct(row, categories, tags, classId),
                row,
              );
              await commitDocument(productCollection.name, id, doc, {
                actor: staff.actor,
                session: staff.session,
                ctx: context.access,
                expectedRevision: existingExternal
                  ? z.int().positive().parse(existingExternal.doc._revision)
                  : 0,
                expectedPendingVersion: 0,
                summary: `Imported non-variant product from CSV row ${row.row}.`,
              });
              await importExtensionFields({ row, productId: id, extensions, transaction, context });
              importedIds.set(row.sku, id);
              if (existingExternal) {
                updated += 1;
              } else {
                imported += 1;
              }
              continue;
            }
            if (existing) {
              importedIds.set(row.sku, existing.product.id);
              const productDoc = mergeExistingProduct(
                row,
                existing.product,
                categories,
                tags,
                classId,
              );
              const variantDoc = mergeExistingVariant(row, existing.variant, existing.product.id);
              if (weightColumnPresent(row)) {
                productDoc.weight = row.weight ?? "";
                variantDoc.weight = "";
              }
              if (row.dimensions) {
                for (const axis of ["length", "width", "height"] as const) {
                  if (row.dimensions[axis] !== undefined) {
                    variantDoc[axis] = "";
                  }
                }
              }
              await commitDocument(productCollection.name, existing.product.id, productDoc, {
                actor: staff.actor,
                session: staff.session,
                ctx: context.access,
                expectedRevision: z.int().positive().parse(existing.product.doc._revision),
                expectedPendingVersion: 0,
                summary: `Updated product from CSV row ${row.row}.`,
              });
              await commitDocument(productVariantCollection.name, existing.variant.id, variantDoc, {
                actor: staff.actor,
                session: staff.session,
                ctx: context.access,
                expectedRevision: z.int().positive().parse(existing.variant.doc._revision),
                expectedPendingVersion: 0,
                summary: `Updated product variant from CSV row ${row.row}.`,
              });
              await importExtensionFields({
                row,
                productId: existing.product.id,
                extensions,
                transaction,
                context,
              });
              updated += 1;
            } else {
              const productId = `product-${crypto.randomUUID()}`;
              const variantId = `product-variant-${crypto.randomUUID()}`;
              importedIds.set(row.sku, productId);
              const productDoc = newProduct(row, categories, tags, classId);
              const variantDoc = newVariant(row, productId);
              if (weightColumnPresent(row)) {
                productDoc.weight = row.weight ?? "";
              }
              await commitDocument(productCollection.name, productId, productDoc, {
                actor: staff.actor,
                session: staff.session,
                ctx: context.access,
                expectedRevision: 0,
                expectedPendingVersion: 0,
                summary: `Imported product from CSV row ${row.row}.`,
              });
              await commitDocument(productVariantCollection.name, variantId, variantDoc, {
                actor: staff.actor,
                session: staff.session,
                ctx: context.access,
                expectedRevision: 0,
                expectedPendingVersion: 0,
                summary: `Imported product variant from CSV row ${row.row}.`,
              });
              await importExtensionFields({
                row,
                productId,
                extensions,
                transaction,
                context,
              });
              imported += 1;
            }
          }
          const linkedRows = checked.rows.filter(
            (row) =>
              !checked.skipped.has(row.sku) &&
              (row.upsells !== undefined ||
                row.crossSells !== undefined ||
                row.groupedProducts !== undefined),
          );
          if (linkedRows.length) {
            const [currentProducts, currentVariants] = await Promise.all([
              readAll(transaction, productCollection.name),
              readAll(transaction, productVariantCollection.name),
            ]);
            const currentById = new Map(currentProducts.map((product) => [product.id, product]));
            const currentBySku = bySku(currentVariants);
            const currentParentSkus = bySku(currentProducts);
            function resolveLinks(skus: ReadonlyArray<string>, allowVariable = false) {
              return skus.map((sku) => {
                const candidates = currentBySku.get(sku) ?? [];
                const parents = currentParentSkus.get(sku) ?? [];
                if (
                  allowVariable &&
                  candidates.length === 0 &&
                  parents.length === 1 &&
                  parents[0].doc.productType === "variable" &&
                  parents[0].doc.published === true
                ) {
                  return parents[0].id;
                }
                const id = candidates[0]?.doc.product;
                if (
                  parents.length > 0 ||
                  candidates.length !== 1 ||
                  typeof id !== "string" ||
                  currentById.get(id)?.doc.productType !== "simple"
                ) {
                  throw new CmsError("A linked product changed during import.", "CONFLICT");
                }
                return id;
              });
            }
            for (const row of linkedRows) {
              const id = importedIds.get(row.sku);
              const product = id ? currentById.get(id) : undefined;
              if (!product) {
                throw new CmsError("An imported product changed during import.", "CONFLICT");
              }
              await commitDocument(
                productCollection.name,
                product.id,
                {
                  ...product.doc,
                  ...(row.groupedProducts !== undefined
                    ? { groupedProducts: resolveLinks(row.groupedProducts) }
                    : null),
                  ...(row.upsells !== undefined
                    ? { upsells: resolveLinks(row.upsells, true) }
                    : null),
                  ...(row.crossSells !== undefined
                    ? { crossSells: resolveLinks(row.crossSells, true) }
                    : null),
                },
                {
                  actor: staff.actor,
                  session: staff.session,
                  ctx: context.access,
                  expectedRevision: z.int().positive().parse(product.doc._revision),
                  expectedPendingVersion: 0,
                  summary: `Updated product links from CSV row ${row.row}.`,
                },
              );
            }
          }
          return {
            status: "imported" as const,
            imported,
            updated,
            skipped: checked.skipped.size,
            errors: [],
            warnings: checked.warnings,
          };
        });
      },
    }),
  ];
}
