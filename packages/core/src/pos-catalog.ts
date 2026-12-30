import { createHash } from "node:crypto";
import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext, ReadResult } from "@tanstack/cms-core";
import { getAs, listAs, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import { STAFF_ROLES } from "./access.ts";
import { readCatalogVariationOptions, variationSelectionConstraints } from "./catalog.ts";
import { parseCatalogVariant } from "./catalog-variant.ts";
import { productCollection, productVariantCollection } from "./collections/index.ts";
import type { PointOfSaleOptions, PosStaffAction } from "./types.ts";
import { posProductHasNoDownloads } from "./pos-eligibility.ts";
import { posBarcodeSchema } from "./pos-barcode.ts";
import { loadStoreTimeZone } from "./store-time-zone.ts";

const scanLimit = 5000;
const searchInput = z.strictObject({
  query: z.string().trim().min(1).max(100),
  limit: z.int().min(1).max(50).default(25),
});

export async function requirePosCatalogStaff(
  context: CmsOpContext,
  config?: PointOfSaleOptions,
  action: PosStaffAction = "catalog",
  locationId?: string,
) {
  const { request, session } = context;
  if (
    !request ||
    !["api", "human"].includes(context.actor) ||
    session.agent ||
    !session.isAuthenticated ||
    !session.user?.id ||
    session.scope?.apiKeyId ||
    session.scope?.collections
  ) {
    throw new CmsError("An authenticated POS staff session is required.", "FORBIDDEN");
  }
  if (config?.authorizeStaff) {
    let allowed: boolean;
    try {
      allowed = (await config.authorizeStaff({ request, session, action, locationId })) === true;
    } catch {
      allowed = false;
    }
    if (!allowed) {
      throw new CmsError("This POS action is not authorized.", "FORBIDDEN");
    }
    return;
  }
  if (!STAFF_ROLES.some((role) => role === session.role)) {
    throw new CmsError("POS catalog access requires a CMS staff session.", "FORBIDDEN");
  }
  const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
  assertCollectionAccess(session, productCollection.name, "read");
  assertCollectionAccess(session, productVariantCollection.name, "read");
}

async function publishedRecords(collection: string) {
  const context = systemContext("Read published records for the authorized POS catalog", {
    mode: "live",
  });
  const records: Array<ReadResult> = [];
  let cursor: string | undefined;
  do {
    const page = await listAs(context, {
      collection,
      cursor,
      limit: 100,
      populate: false,
      where: { published: true },
    });
    records.push(...page.items);
    cursor = page.nextCursor;
    if (records.length >= scanLimit && cursor) {
      throw new CmsError("POS catalog exceeds the supported scan limit.", "CONFLICT");
    }
  } while (cursor);
  return records;
}

async function readPosCatalog() {
  const [products, variants, timeZone] = await Promise.all([
    publishedRecords(productCollection.name),
    publishedRecords(productVariantCollection.name),
    loadStoreTimeZone(),
  ]);
  const eligible = new Map(
    products.flatMap(({ id, doc }) =>
      doc.published === true &&
      (doc.posVisible === undefined || doc.posVisible === true) &&
      typeof doc.title === "string" &&
      (doc.productType === undefined ||
        doc.productType === "simple" ||
        doc.productType === "variable")
        ? [[id, { title: doc.title, backorders: doc.backorders, doc }] as const]
        : [],
    ),
  );
  const now = Date.now();
  return variants
    .flatMap((row) => {
      if (row.doc.published !== true || typeof row.doc.product !== "string") {
        return [];
      }
      const product = eligible.get(row.doc.product);
      if (!product || !posProductHasNoDownloads(product.doc, row.doc)) {
        return [];
      }
      const variant = parseCatalogVariant(row, {
        now,
        timeZone,
        productBackorders: product.backorders,
      });
      if (!variant) {
        return [];
      }
      const barcode = posBarcodeSchema.safeParse(row.doc.gtin);
      return [
        {
          productId: variant.product,
          variantId: variant.id,
          title: product.title,
          sku: variant.sku,
          barcode: barcode.success ? barcode.data : null,
          amount: variant.amount,
          currency: variant.currency,
          inStock: variant.inStock,
        },
      ];
    })
    .sort((a, b) => a.title.localeCompare(b.title) || a.variantId.localeCompare(b.variantId));
}

export function posCatalogOps(config?: PointOfSaleOptions) {
  return [
    ...(config
      ? [
          defineOp({
            name: "tancommerceGetPosCatalogFeed",
            method: "GET",
            access: "public",
            description:
              "Generate a current, authorized POS catalog snapshot for a host integration.",
            input: z.strictObject({
              destination: z.string().trim().min(1).max(64),
              knownVersion: z.hash("sha256").optional(),
            }),
            async run(input, context) {
              await requirePosCatalogStaff(context, config, "catalog_feed");
              if (input.destination !== "pos") {
                throw new CmsError("This POS feed destination is unsupported.", "CONFLICT", {
                  reason: "POS_FEED_DESTINATION_UNSUPPORTED",
                });
              }
              const items = await readPosCatalog();
              const canonical = [...items].sort((a, b) =>
                a.variantId < b.variantId ? -1 : a.variantId > b.variantId ? 1 : 0,
              );
              const version = createHash("sha256")
                .update(JSON.stringify(["tancommerce-pos-v1", canonical]))
                .digest("hex");
              const base = {
                destination: "pos" as const,
                schemaVersion: 1 as const,
                version,
                count: items.length,
              };
              if (input.knownVersion === version) {
                return { ...base, status: "unchanged" as const };
              }
              return {
                ...base,
                status: "updated" as const,
                generatedAt: new Date().toISOString(),
                items,
              };
            },
          }),
        ]
      : []),
    defineOp({
      name: "tancommerceSearchPosCatalog",
      method: "GET",
      access: "public",
      description: "Search the published POS catalog as authorized CMS staff.",
      input: searchInput,
      async run(input, context) {
        await requirePosCatalogStaff(context, config);
        const query = input.query.toLocaleLowerCase();
        const matches = (await readPosCatalog()).filter(
          (item) =>
            item.title.toLocaleLowerCase().includes(query) ||
            item.sku.toLocaleLowerCase().includes(query),
        );
        return { items: matches.slice(0, input.limit), hasMore: matches.length > input.limit };
      },
    }),
    defineOp({
      name: "tancommerceGetPosVariationChoices",
      method: "GET",
      access: "public",
      description: "Read published attribute choices for an authorized POS variant.",
      input: z.strictObject({ variantId: z.string().min(1).max(200) }),
      async run(input, context) {
        await requirePosCatalogStaff(context, config);
        const item = (await readPosCatalog()).find(
          ({ variantId }) => variantId === input.variantId,
        );
        if (!item) {
          throw new CmsError("This product is unavailable for POS.", "CONFLICT", {
            reason: "POS_PRODUCT_UNAVAILABLE",
          });
        }
        const variant = await getAs(
          systemContext("Read authorized POS variation choices", { mode: "live" }),
          {
            collection: productVariantCollection.name,
            id: item.variantId,
            populate: false,
          },
        );
        if (!variant || variant.doc.product !== item.productId || variant.doc.published !== true) {
          throw new CmsError("This product is unavailable for POS.", "CONFLICT", {
            reason: "POS_PRODUCT_UNAVAILABLE",
          });
        }
        const product = await getAs(
          systemContext("Read authorized POS product type", { mode: "live" }),
          {
            collection: productCollection.name,
            id: item.productId,
            populate: false,
          },
        );
        if (
          !product ||
          product.doc.published !== true ||
          (product.doc.posVisible !== undefined && product.doc.posVisible !== true) ||
          !posProductHasNoDownloads(product.doc, variant.doc)
        ) {
          throw new CmsError("This product is unavailable for POS.", "CONFLICT", {
            reason: "POS_PRODUCT_UNAVAILABLE",
          });
        }
        if (product.doc.productType !== "variable") {
          return { requiresSelection: false, attributes: [] };
        }
        const options = await readCatalogVariationOptions(item.productId);
        const constraints = variationSelectionConstraints(variant.doc, options);
        if (!options.length || !constraints) {
          throw new CmsError("POS variation choices are unavailable.", "CONFLICT", {
            reason: "POS_VARIATION_UNAVAILABLE",
          });
        }
        return {
          requiresSelection: constraints.terms.length < options.length,
          attributes: options.map((option) => ({
            ...option,
            terms: option.terms.filter(
              ({ id }) =>
                constraints.terms.includes(id) ||
                !option.terms.some((term) => constraints.terms.includes(term.id)),
            ),
          })),
        };
      },
    }),
    defineOp({
      name: "tancommerceScanPosBarcode",
      method: "GET",
      access: "public",
      description: "Resolve an exact numeric GTIN in the authorized POS catalog.",
      input: z.strictObject({ barcode: posBarcodeSchema }),
      async run(input, context) {
        await requirePosCatalogStaff(context, config);
        const matches = (await readPosCatalog()).filter((item) => item.barcode === input.barcode);
        if (matches.length !== 1) {
          return { status: matches.length ? ("ambiguous" as const) : ("not_found" as const) };
        }
        return { status: "matched" as const, item: matches[0] };
      },
    }),
  ] as const;
}
