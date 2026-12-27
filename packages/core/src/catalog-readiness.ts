import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext, ReadResult } from "@tanstack/cms-core";
import { listAs, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import { STAFF_ROLES } from "./access.ts";
import { productCollection, productVariantCollection } from "./collections/index.ts";
import { posBarcodeSchema } from "./pos-barcode.ts";

const scanLimit = 1000;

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
    throw new CmsError("Catalog readiness requires a CMS staff session.", "FORBIDDEN");
  }
  const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
  assertCollectionAccess(session, productCollection.name, "read");
  assertCollectionAccess(session, productVariantCollection.name, "read");
}

async function published(collection: string) {
  const context = systemContext("Read authorized catalog readiness data", { mode: "live" });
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
    if (records.length > scanLimit || (records.length === scanLimit && cursor)) {
      throw new CmsError("Catalog readiness exceeds the supported scan limit.", "CONFLICT");
    }
  } while (cursor);
  return records;
}

/** Read-only local checks. No catalog data is sent to an external channel. */
export function catalogReadinessOps() {
  return [
    defineOp({
      name: "tancommerceGetCatalogReadiness",
      method: "GET",
      access: "public",
      description: "Check supported published catalog fields for agent shopping readiness.",
      input: z.strictObject({}),
      async run(_input, context) {
        await requireStaff(context);
        const [products, variants] = await Promise.all([
          published(productCollection.name),
          published(productVariantCollection.name),
        ]);
        const variantsByProduct = new Map<string, Array<ReadResult>>();
        for (const variant of variants) {
          if (variant.doc.published === true && typeof variant.doc.product === "string") {
            const children = variantsByProduct.get(variant.doc.product) ?? [];
            children.push(variant);
            variantsByProduct.set(variant.doc.product, children);
          }
        }
        const items = [];
        let skippedProducts = 0;
        for (const { id, doc } of products) {
          if (
            doc.published !== true ||
            doc.catalogVisibility === "hidden" ||
            (doc.productType !== undefined &&
              doc.productType !== "simple" &&
              doc.productType !== "variable")
          ) {
            skippedProducts++;
            continue;
          }
          const children = variantsByProduct.get(id) ?? [];
          const issues: Array<{
            variantId: string | null;
            code: "missing_variant" | "missing_gtin" | "missing_price";
          }> = [];
          if (!children.length) {
            issues.push({ variantId: null, code: "missing_variant" });
          }
          for (const variant of children) {
            const physical =
              doc.virtual !== true &&
              variant.doc.virtual !== true &&
              !(Array.isArray(doc.downloadFiles) && doc.downloadFiles.length) &&
              !(Array.isArray(variant.doc.downloadFiles) && variant.doc.downloadFiles.length);
            if (physical && !posBarcodeSchema.safeParse(variant.doc.gtin).success) {
              issues.push({ variantId: variant.id, code: "missing_gtin" });
            }
            const regular = variant.doc.priceCents;
            const sale = variant.doc.salePriceCents;
            const hasPrice =
              (typeof regular === "number" && Number.isSafeInteger(regular) && regular > 0) ||
              (variant.doc.salePriceEnabled === true &&
                typeof sale === "number" &&
                Number.isSafeInteger(sale) &&
                sale > 0);
            if (!hasPrice) {
              issues.push({ variantId: variant.id, code: "missing_price" });
            }
          }
          items.push({ productId: id, issues });
        }
        return { schemaVersion: 1, scope: "local_catalog" as const, items, skippedProducts };
      },
    }),
  ] as const;
}
