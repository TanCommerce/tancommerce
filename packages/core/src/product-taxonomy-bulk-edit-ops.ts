import { createHash } from "node:crypto";
import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import type { IndexedDocumentRecord } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { STAFF_ROLES } from "./access.ts";
import {
  productBrandCollection,
  productCategoryCollection,
  productCollection,
} from "./collections/index.ts";

const taxonomyChange = z.strictObject({
  add: z.array(z.string().min(1).max(200)).max(5000).default([]),
  remove: z.array(z.string().min(1).max(200)).max(5000).default([]),
});

const inputSchema = z
  .strictObject({
    productIds: z.array(z.string().min(1).max(200)).min(1).max(5000),
    categories: taxonomyChange.default({ add: [], remove: [] }),
    brands: taxonomyChange.default({ add: [], remove: [] }),
    applyToken: z.hash("sha256").optional(),
  })
  .superRefine((input, context) => {
    if (new Set(input.productIds).size !== input.productIds.length) {
      context.addIssue({
        code: "custom",
        path: ["productIds"],
        message: "Product IDs must be unique.",
      });
    }
    for (const [field, change] of Object.entries({
      categories: input.categories,
      brands: input.brands,
    })) {
      const add = new Set(change.add);
      const remove = new Set(change.remove);
      if (
        add.size !== change.add.length ||
        remove.size !== change.remove.length ||
        [...add].some((id) => remove.has(id))
      ) {
        context.addIssue({
          code: "custom",
          path: [field],
          message: "Taxonomy edits must be distinct.",
        });
      }
    }
    if (
      input.categories.add.length +
        input.categories.remove.length +
        input.brands.add.length +
        input.brands.remove.length ===
      0
    ) {
      context.addIssue({ code: "custom", message: "Select at least one taxonomy change." });
    }
  });

type ProductRecord = IndexedDocumentRecord;
type TaxonomyChange = z.infer<typeof taxonomyChange>;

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
    throw new CmsError("Product taxonomy bulk edits require authenticated CMS staff.", "FORBIDDEN");
  }
  const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
  assertCollectionAccess(session, productCollection.name, "read");
  assertCollectionAccess(session, productCollection.name, "update");
  assertCollectionAccess(session, productCollection.name, "publish");
  for (const collection of [productCategoryCollection, productBrandCollection]) {
    assertCollectionAccess(session, collection.name, "read");
  }
  return { actor: session.user.id, session };
}

function requireAtomicStorage(storage: {
  readOnly?: boolean;
  transactionMode?: "atomic" | "batch" | "composite";
}) {
  if (
    storage.readOnly ||
    storage.transactionMode === "batch" ||
    storage.transactionMode === "composite"
  ) {
    throw new CmsError(
      "Product taxonomy bulk edits require atomic writable storage.",
      "NOT_CONFIGURED",
    );
  }
}

function idsFor(doc: ProductRecord["doc"], field: "categories" | "brands") {
  const value = doc[field];
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value) || !value.every((id) => typeof id === "string")) {
    throw new CmsError(`Product ${field} assignments are invalid.`, "CONFLICT");
  }
  return [...new Set(value)];
}

function applyChange(current: ReadonlyArray<string>, change: TaxonomyChange) {
  const removed = new Set(change.remove);
  const result = current.filter((id) => !removed.has(id));
  const present = new Set(result);
  for (const id of change.add) {
    if (!present.has(id)) {
      present.add(id);
      result.push(id);
    }
  }
  return result;
}

function checkAssignments(
  records: ReadonlyArray<IndexedDocumentRecord>,
  ids: ReadonlyArray<string>,
  label: string,
) {
  const byId = new Map(records.map((record) => [record.id, record]));
  for (const id of ids) {
    const record = byId.get(id);
    if (!record || record.deletedAt || record.doc.published !== true) {
      throw new CmsError(`A selected ${label} is missing or unpublished.`, "CONFLICT");
    }
  }
}

/** Preview and atomically apply category and brand edits across selected products. */
export function productTaxonomyBulkEditOps() {
  return [
    defineOp({
      name: "tancommerceBulkEditProductTaxonomies",
      method: "POST",
      access: "content.publish",
      description:
        "Preview or atomically add and remove product categories and brands without replacing mixed assignments.",
      input: inputSchema,
      async run(input, context) {
        const staff = await requireStaff(context);
        const { commitDocument, getStorage } = await import("@tanstack/cms-core/server");
        const storage = await getStorage();
        requireAtomicStorage(storage);
        if (!storage.transaction) {
          throw new CmsError("Product taxonomy bulk edits require transactions.", "NOT_CONFIGURED");
        }
        return storage.transaction(async (transaction) => {
          if (!transaction.lockCollection) {
            throw new CmsError(
              "Product taxonomy bulk edits require collection locks.",
              "NOT_CONFIGURED",
            );
          }
          await transaction.lockCollection(productCollection.name);
          await transaction.lockCollection(productCategoryCollection.name);
          await transaction.lockCollection(productBrandCollection.name);
          const products = await transaction.getDocuments(productCollection.name, input.productIds);
          const byId = new Map(products.map((product) => [product.id, product]));
          if (
            products.length !== input.productIds.length ||
            products.some((item) => item.deletedAt)
          ) {
            throw new CmsError("Every selected product must still exist.", "CONFLICT");
          }

          const [categories, brands] = await Promise.all([
            transaction.getDocuments(productCategoryCollection.name, input.categories.add),
            transaction.getDocuments(productBrandCollection.name, input.brands.add),
          ]);
          checkAssignments(categories, input.categories.add, "category");
          checkAssignments(brands, input.brands.add, "brand");

          const changes = input.productIds.map((id) => {
            const product = byId.get(id);
            if (!product) {
              throw new CmsError("A selected product disappeared.", "CONFLICT");
            }
            const currentCategories = idsFor(product.doc, "categories");
            const currentBrands = idsFor(product.doc, "brands");
            const nextCategories = applyChange(currentCategories, input.categories);
            const nextBrands = applyChange(currentBrands, input.brands);
            return {
              id,
              product,
              revision: z.int().positive().parse(product.doc._revision),
              categories: nextCategories,
              brands: nextBrands,
              changed:
                JSON.stringify(currentCategories) !== JSON.stringify(nextCategories) ||
                JSON.stringify(currentBrands) !== JSON.stringify(nextBrands),
            };
          });
          const token = createHash("sha256")
            .update(
              JSON.stringify([
                input.productIds,
                input.categories,
                input.brands,
                changes.map(({ id, revision }) => [id, revision]),
              ]),
            )
            .digest("hex");
          if (input.applyToken && input.applyToken !== token) {
            throw new CmsError(
              "Selected products changed. Preview the bulk edit again.",
              "CONFLICT",
            );
          }

          const changed = changes.filter((change) => change.changed);
          if (input.applyToken) {
            for (const change of changed) {
              await commitDocument(
                productCollection.name,
                change.id,
                {
                  ...change.product.doc,
                  categories: change.categories,
                  brands: change.brands,
                },
                {
                  ctx: context.access,
                  session: staff.session,
                  actor: staff.actor,
                  expectedRevision: change.revision,
                  expectedPendingVersion: 0,
                  summary: "Updated product categories or brands in bulk.",
                },
              );
            }
          }
          return {
            status: input.applyToken ? ("updated" as const) : ("ready" as const),
            token,
            selected: changes.length,
            changed: changed.length,
            unchanged: changes.length - changed.length,
          };
        });
      },
    }),
  ];
}
