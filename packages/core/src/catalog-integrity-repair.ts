import { createHash } from "node:crypto";
import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { assertCollectionAccess, commitDocument, getStorage } from "@tanstack/cms-core/server";
import { z } from "zod";
import { STAFF_ROLES } from "./access.ts";
import { productCollection, productVariantCollection } from "./collections/index.ts";

const idsSchema = z
  .array(z.string().min(1).max(200))
  .min(1)
  .max(100)
  .refine((ids) => new Set(ids).size === ids.length, "Variant IDs must be unique.");

function requireStaff(context: CmsOpContext, write: boolean) {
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
    throw new CmsError("Catalog repair requires a CMS staff session.", "FORBIDDEN");
  }
  assertCollectionAccess(session, productCollection.name, "read");
  assertCollectionAccess(session, productVariantCollection.name, "read");
  if (write) {
    assertCollectionAccess(session, productVariantCollection.name, "update");
    assertCollectionAccess(session, productVariantCollection.name, "publish");
  }
  return session.user.id;
}

async function withCatalogLocks<T>(
  run: (
    tx: Parameters<Parameters<Awaited<ReturnType<typeof getStorage>>["transaction"]>[0]>[0],
  ) => Promise<T>,
) {
  const storage = await getStorage();
  if (storage.readOnly || storage.transactionMode !== "atomic") {
    throw new CmsError("Catalog repair requires atomic storage.", "NOT_CONFIGURED");
  }
  return storage.transaction(async (tx) => {
    if (!tx.lockCollection) {
      throw new CmsError("Catalog repair requires collection locks.", "NOT_CONFIGURED");
    }
    for (const collection of [productCollection.name, productVariantCollection.name].sort()) {
      await tx.lockCollection(collection);
    }
    return run(tx);
  });
}

async function planRepair(
  tx: Parameters<Parameters<Awaited<ReturnType<typeof getStorage>>["transaction"]>[0]>[0],
  variantIds: Array<string>,
) {
  const plan = [];
  for (const id of [...variantIds].sort()) {
    const variant = await tx.getDocument(productVariantCollection.name, id);
    if (!variant || variant.deletedAt || variant.doc.published !== true) {
      throw new CmsError("A selected variant is unavailable or already unpublished.", "CONFLICT");
    }
    const parentId = typeof variant.doc.product === "string" ? variant.doc.product : null;
    const parent = parentId ? await tx.getDocument(productCollection.name, parentId) : null;
    if (parent && !parent.deletedAt && parent.doc.published === true) {
      throw new CmsError("A selected variant has a published parent.", "CONFLICT");
    }
    const revision = z.int().positive().parse(variant.doc._revision);
    const pending = await tx.getPendingFor(productVariantCollection.name, id);
    if (pending) {
      throw new CmsError("A selected variant has a pending change.", "CONFLICT");
    }
    plan.push({
      id,
      revision,
      parentId,
      parentRevision: parent?.doc._revision ?? null,
      parentDeleted: Boolean(parent?.deletedAt),
      document: variant.doc,
    });
  }
  const token = createHash("sha256")
    .update(JSON.stringify(plan.map(({ document: _document, ...entry }) => entry)))
    .digest("hex");
  return { plan, token };
}

/** Explicit, reversible unpublishing of selected variants with unavailable parents. */
export function catalogIntegrityRepairOps() {
  return [
    defineOp({
      name: "tancommercePreviewOrphanVariantUnpublish",
      method: "POST",
      access: "public",
      description: "Preview unpublishing selected variants without a published parent.",
      input: z.strictObject({ variantIds: idsSchema }),
      async run({ variantIds }, context) {
        requireStaff(context, false);
        return withCatalogLocks(async (tx) => {
          const { plan, token } = await planRepair(tx, variantIds);
          return { variantIds: plan.map(({ id }) => id), previewToken: token };
        });
      },
    }),
    defineOp({
      name: "tancommerceUnpublishOrphanVariants",
      method: "POST",
      access: "public",
      description: "Unpublish previewed variants whose parents remain unavailable.",
      input: z.strictObject({ variantIds: idsSchema, previewToken: z.hash("sha256") }),
      async run({ variantIds, previewToken }, context) {
        const actor = requireStaff(context, true);
        return withCatalogLocks(async (tx) => {
          const { plan, token } = await planRepair(tx, variantIds);
          if (token !== previewToken) {
            throw new CmsError("Catalog repair preview changed.", "CONFLICT");
          }
          for (const entry of plan) {
            await commitDocument(
              productVariantCollection.name,
              entry.id,
              { ...entry.document, published: false, publishAt: undefined },
              {
                actor,
                session: context.session,
                ctx: context.access,
                expectedRevision: entry.revision,
                expectedPendingVersion: 0,
                summary: "Unpublish variant without a published parent.",
              },
            );
          }
          return { unpublished: plan.length };
        });
      },
    }),
  ] as const;
}
