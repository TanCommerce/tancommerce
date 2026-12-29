import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { assertCollectionAccess, getStorage } from "@tanstack/cms-core/server";
import { z } from "zod";
import { STAFF_ROLES } from "./access.ts";
import { productCollection, productVariantCollection } from "./collections/index.ts";

type CatalogRecord = {
  id: string;
  doc: { sku?: unknown; product?: unknown; published?: unknown; productType?: unknown };
};

type IntegrityIssue = {
  collection: "product" | "product_variant";
  id: string;
  code:
    | "invalid_sku"
    | "duplicate_sku"
    | "missing_parent"
    | "unpublished_parent"
    | "missing_published_variant";
};

const scanLimit = 5000;
const issueLimit = 1000;

export function inspectCatalogIntegrity(
  products: Array<CatalogRecord>,
  variants: Array<CatalogRecord>,
) {
  const issues: Array<IntegrityIssue> = [];
  const productById = new Map(products.map((product) => [product.id, product]));
  const publishedChildren = new Set<string>();
  const skus = new Map<string, Array<{ collection: IntegrityIssue["collection"]; id: string }>>();
  function recordSku(
    record: CatalogRecord,
    collection: IntegrityIssue["collection"],
    required: boolean,
  ) {
    const sku = record.doc.sku;
    if (sku === undefined || sku === null || sku === "") {
      if (required) {
        issues.push({ collection, id: record.id, code: "invalid_sku" });
      }
      return;
    }
    if (typeof sku !== "string" || sku.trim() !== sku || sku.length > 200 || !sku.trim()) {
      issues.push({ collection, id: record.id, code: "invalid_sku" });
      return;
    }
    const matches = skus.get(sku) ?? [];
    matches.push({ collection, id: record.id });
    skus.set(sku, matches);
  }
  for (const product of products) {
    if (product.doc.productType === "variable") {
      recordSku(product, "product", false);
    }
  }
  for (const variant of variants) {
    recordSku(variant, "product_variant", true);
    const parent =
      typeof variant.doc.product === "string" ? productById.get(variant.doc.product) : undefined;
    if (!parent) {
      issues.push({ collection: "product_variant", id: variant.id, code: "missing_parent" });
    } else if (variant.doc.published === true) {
      if (parent.doc.published !== true) {
        issues.push({ collection: "product_variant", id: variant.id, code: "unpublished_parent" });
      } else {
        publishedChildren.add(parent.id);
      }
    }
  }
  for (const product of products) {
    if (
      product.doc.published === true &&
      product.doc.productType === "variable" &&
      !publishedChildren.has(product.id)
    ) {
      issues.push({ collection: "product", id: product.id, code: "missing_published_variant" });
    }
  }
  for (const matches of skus.values()) {
    if (matches.length > 1) {
      for (const match of matches) {
        issues.push({ ...match, code: "duplicate_sku" });
      }
    }
  }
  issues.sort(
    (a, b) =>
      a.collection.localeCompare(b.collection) ||
      a.id.localeCompare(b.id) ||
      a.code.localeCompare(b.code),
  );
  return {
    issueCount: issues.length,
    issues: issues.slice(0, issueLimit),
    truncated: issues.length > issueLimit,
  };
}

async function readCatalog(collection: string): Promise<Array<CatalogRecord>> {
  const storage = await getStorage();
  const rows: Array<CatalogRecord> = [];
  while (true) {
    const page = await storage.queryDocuments({
      collections: [collection],
      publishedOnly: false,
      sort: { field: "id", dir: "asc" },
      limit: 100,
      offset: rows.length,
    });
    if (page.total > scanLimit || rows.length + page.items.length > scanLimit) {
      throw new CmsError("Catalog integrity exceeds the supported scan limit.", "CONFLICT");
    }
    rows.push(...page.items);
    if (!page.items.length || rows.length >= page.total) {
      break;
    }
  }
  return rows.filter((row) => !("deletedAt" in row) || !row.deletedAt);
}

/** Observational checks for staff. No records are changed or sent externally. */
export function catalogIntegrityOps() {
  return [
    defineOp({
      name: "tancommerceGetCatalogIntegrity",
      method: "GET",
      access: "public",
      description: "Inspect supported catalog relationships and SKU integrity.",
      input: z.strictObject({}),
      async run(_input, context: CmsOpContext) {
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
          throw new CmsError("Catalog integrity requires a CMS staff session.", "FORBIDDEN");
        }
        for (const collection of [productCollection, productVariantCollection]) {
          assertCollectionAccess(session, collection.name, "read");
        }
        const [products, variants] = await Promise.all([
          readCatalog(productCollection.name),
          readCatalog(productVariantCollection.name),
        ]);
        return {
          schemaVersion: 1,
          products: products.length,
          variants: variants.length,
          ...inspectCatalogIntegrity(products, variants),
        };
      },
    }),
  ] as const;
}
