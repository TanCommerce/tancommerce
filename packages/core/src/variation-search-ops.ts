import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import type { IndexedDocumentRecord, StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { STAFF_ROLES } from "./access.ts";
import {
  productAttributeCollection,
  productAttributeTermCollection,
  productCollection,
  productVariantCollection,
} from "./collections/index.ts";

const inputSchema = z
  .strictObject({
    search: z.string().trim().min(1).max(200).optional(),
    productId: z.string().min(1).max(200).optional(),
  })
  .refine(({ search, productId }) => search || productId, {
    message: "Provide a search phrase or a variable product ID.",
  });

const resultLimit = 30;
const candidateLimit = 100;

function arrayOfStrings(value: unknown) {
  return Array.isArray(value) && value.every((item) => typeof item === "string") ? value : [];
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
      "Variation search requires an authenticated CMS staff session.",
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
}

async function findCandidates(
  storage: StorageOps,
  search: string | undefined,
  productId?: string,
): Promise<Array<IndexedDocumentRecord>> {
  const baseWhere = [{ field: "isActive", value: true }] as const;
  const variantWhere = productId
    ? [...baseWhere, { field: "product", value: productId }]
    : baseWhere;
  const variantSearch = storage.queryDocuments({
    collections: [productVariantCollection.name],
    where: variantWhere,
    publishedOnly: true,
    limit: candidateLimit,
    ...(search ? { search } : null),
  });
  if (productId) {
    const [parent, direct, matchingTerms] = await Promise.all([
      storage.getDocument(productCollection.name, productId),
      variantSearch,
      search
        ? storage.queryDocuments({
            collections: [productAttributeTermCollection.name],
            search,
            publishedOnly: true,
            limit: candidateLimit,
          })
        : Promise.resolve({ items: [] as Array<IndexedDocumentRecord> }),
    ]);
    if (
      !parent ||
      parent.deletedAt ||
      parent.doc.published !== true ||
      parent.doc.productType !== "variable"
    ) {
      return [];
    }
    const listed = await storage.queryDocuments({
      collections: [productVariantCollection.name],
      where: [
        { field: "isActive", value: true },
        { field: "product", value: productId },
      ],
      publishedOnly: true,
      limit: candidateLimit,
    });
    const termIds = matchingTerms.items.map(({ id }) => id);
    const byTerm = termIds.length
      ? await storage.queryDocuments({
          collections: [productVariantCollection.name],
          where: [
            { field: "isActive", value: true },
            { field: "product", value: productId },
            { field: "variationAttributeTerms", op: "in", value: termIds },
          ],
          publishedOnly: true,
          limit: candidateLimit,
        })
      : { items: [] as Array<IndexedDocumentRecord> };
    return [
      ...new Map(
        [...direct.items, ...listed.items, ...byTerm.items].map((row) => [row.id, row]),
      ).values(),
    ];
  }

  if (!search) {
    return [];
  }
  const [direct, matchingProducts, matchingTerms] = await Promise.all([
    variantSearch,
    storage.queryDocuments({
      collections: [productCollection.name],
      search,
      where: [{ field: "productType", value: "variable" }],
      publishedOnly: true,
      limit: candidateLimit,
    }),
    storage.queryDocuments({
      collections: [productAttributeTermCollection.name],
      search,
      publishedOnly: true,
      limit: candidateLimit,
    }),
  ]);
  const productIds = matchingProducts.items.map(({ id }) => id);
  const termIds = matchingTerms.items.map(({ id }) => id);
  const relatedQueries: Array<Promise<{ items: Array<IndexedDocumentRecord> }>> = [];
  if (productIds.length) {
    relatedQueries.push(
      storage.queryDocuments({
        collections: [productVariantCollection.name],
        where: [
          { field: "isActive", value: true },
          { field: "product", op: "in", value: productIds },
        ],
        publishedOnly: true,
        limit: candidateLimit,
      }),
    );
  }
  if (termIds.length) {
    relatedQueries.push(
      storage.queryDocuments({
        collections: [productVariantCollection.name],
        where: [
          { field: "isActive", value: true },
          { field: "variationAttributeTerms", op: "in", value: termIds },
        ],
        publishedOnly: true,
        limit: candidateLimit,
      }),
    );
  }
  const related = await Promise.all(relatedQueries);
  return [
    ...new Map(
      [...direct.items, ...related.flatMap(({ items }) => items)].map((row) => [row.id, row]),
    ).values(),
  ];
}

/** Search active, published variations for CMS staff with an optional variable-product scope. */
export function variationSearchOps() {
  return [
    defineOp({
      name: "tancommerceSearchProductVariations",
      method: "POST",
      access: "public",
      description: "Search active, published variations as CMS staff.",
      input: inputSchema,
      async run(input, context) {
        await requireStaff(context);
        const storage = (await import("@tanstack/cms-core/server")).getStorage();
        const db = await storage;
        const candidates = await findCandidates(db, input.search, input.productId);
        if (!candidates.length) {
          return { items: [] };
        }
        const parentIds = [
          ...new Set(
            candidates.flatMap(({ doc }) => (typeof doc.product === "string" ? [doc.product] : [])),
          ),
        ];
        const termIds = [
          ...new Set(candidates.flatMap(({ doc }) => arrayOfStrings(doc.variationAttributeTerms))),
        ];
        const [parents, terms] = await Promise.all([
          db.getDocuments(productCollection.name, parentIds),
          db.getDocuments(productAttributeTermCollection.name, termIds),
        ]);
        const attributeIds = [
          ...new Set([
            ...candidates.flatMap(({ doc }) => arrayOfStrings(doc.variationAnyAttributes)),
            ...terms.flatMap(({ doc }) =>
              typeof doc.attribute === "string" ? [doc.attribute] : [],
            ),
          ]),
        ];
        const attributes = await db.getDocuments(productAttributeCollection.name, attributeIds);
        const parentById = new Map(parents.map((row) => [row.id, row]));
        const attributeById = new Map(attributes.map((row) => [row.id, row]));
        const termById = new Map(terms.map((row) => [row.id, row]));
        const normalizedTerms =
          input.search?.toLocaleLowerCase().split(/\s+/u).filter(Boolean) ?? [];
        const items = candidates.flatMap((row) => {
          const parentId = typeof row.doc.product === "string" ? row.doc.product : "";
          const parent = parentById.get(parentId);
          if (
            !parent ||
            parent.deletedAt ||
            parent.doc.published !== true ||
            parent.doc.productType !== "variable" ||
            row.doc.published !== true ||
            row.doc.isActive !== true ||
            typeof row.doc.sku !== "string" ||
            typeof parent.doc.title !== "string"
          ) {
            return [];
          }
          const variationAttributes = arrayOfStrings(row.doc.variationAttributeTerms).flatMap(
            (termId) => {
              const term = termById.get(termId);
              if (!term || term.deletedAt || term.doc.published !== true) {
                return [];
              }
              const attributeId = typeof term.doc.attribute === "string" ? term.doc.attribute : "";
              const attribute = attributeById.get(attributeId);
              return typeof term.doc.name === "string"
                ? [
                    {
                      name: typeof attribute?.doc.name === "string" ? attribute.doc.name : "Option",
                      value: term.doc.name,
                    },
                  ]
                : [];
            },
          );
          const wildcardAttributes = arrayOfStrings(row.doc.variationAnyAttributes).flatMap(
            (attributeId) => {
              const attribute = attributeById.get(attributeId);
              return attribute &&
                !attribute.deletedAt &&
                attribute.doc.published === true &&
                typeof attribute.doc.name === "string"
                ? [{ name: attribute.doc.name, value: "Any" }]
                : [];
            },
          );
          const labels = [...variationAttributes, ...wildcardAttributes].map(
            ({ name, value }) => `${name}: ${value}`,
          );
          const title = labels.length
            ? `${parent.doc.title} — ${labels.join(", ")}`
            : `${parent.doc.title} — ${row.doc.sku}`;
          const searchable = `${title} ${row.doc.sku}`.toLocaleLowerCase();
          if (!normalizedTerms.every((term) => searchable.includes(term))) {
            return [];
          }
          return [
            {
              id: row.id,
              productId: parentId,
              productTitle: parent.doc.title,
              sku: row.doc.sku,
              title,
              attributes: [...variationAttributes, ...wildcardAttributes],
            },
          ];
        });
        items.sort(
          (left, right) => left.title.localeCompare(right.title) || left.id.localeCompare(right.id),
        );
        return { items: items.slice(0, resultLimit) };
      },
    }),
  ];
}
