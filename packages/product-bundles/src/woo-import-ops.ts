import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext, CmsSession } from "@tanstack/cms-core";
import {
  assertCollectionAccess,
  commitDocument,
  getStorage,
  systemContext,
} from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { parseProductBundleDocument, productBundleCollection } from "./definition.ts";
import { productBundleSchema } from "./rules.ts";

export type BundleImportAuthorization = (input: {
  session: CmsSession;
  transaction: StorageOps;
  sourceProductId: number;
  productId: string;
  bundle: z.output<typeof productBundleSchema>;
}) => boolean | Promise<boolean>;

const productId = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value === value.trim());
const imports = z
  .array(
    z.strictObject({
      sourceProductId: z.int().positive().safe(),
      productId,
      bundle: productBundleSchema,
    }),
  )
  .min(1)
  .max(25)
  .refine(
    (rows) =>
      new Set(rows.map((row) => row.sourceProductId)).size === rows.length &&
      new Set(rows.map((row) => row.productId)).size === rows.length,
    "Source and destination products must be distinct.",
  );
const token = (value: z.output<typeof imports>) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

function requireStaff(context: CmsOpContext) {
  const { session } = context;
  if (
    !context.request ||
    !["api", "human"].includes(context.actor) ||
    !session.isAuthenticated ||
    !session.user?.id ||
    session.agent ||
    session.scope?.apiKeyId ||
    session.scope?.collections ||
    !["admin", "editor"].includes(session.role ?? "")
  ) {
    throw new CmsError("Bundle import requires a CMS staff session.", "FORBIDDEN");
  }
  assertCollectionAccess(session, productBundleCollection.name, "read");
  assertCollectionAccess(session, productBundleCollection.name, "create");
  return session.user.id;
}

export function wooBundleImportOps(authorize: BundleImportAuthorization) {
  async function execute(context: CmsOpContext, rows: z.output<typeof imports>, apply: boolean) {
    const actor = requireStaff(context);
    const storage = await getStorage();
    if (storage.readOnly || storage.transactionMode !== "atomic") {
      throw new CmsError("Bundle import requires atomic storage.", "NOT_CONFIGURED");
    }
    return storage.transaction(async (tx) => {
      if (!tx.lockCollection) {
        throw new CmsError("Bundle import requires collection locks.", "NOT_CONFIGURED");
      }
      await tx.lockCollection("product");
      await tx.lockCollection("product_variant");
      await tx.lockCollection(productBundleCollection.name);
      const pending = [];
      let unchanged = 0;
      for (const row of rows) {
        if (
          (await authorize({
            session: context.session,
            transaction: tx,
            sourceProductId: row.sourceProductId,
            productId: row.productId,
            bundle: row.bundle,
          })) !== true
        ) {
          throw new CmsError("Bundle import is not authorized.", "FORBIDDEN");
        }
        const parent = await tx.getDocument("product", row.productId);
        if (
          !parent ||
          parent.deletedAt ||
          parent.doc.productType !== "bundle" ||
          parent.doc.published !== false ||
          parent.doc.publishAt
        ) {
          throw new CmsError("Import requires an unpublished bundle product.", "CONFLICT");
        }
        for (const component of row.bundle.components) {
          const product = await tx.getDocument("product", component.productId);
          if (
            !product ||
            product.deletedAt ||
            product.doc.published !== true ||
            component.productId === row.productId ||
            (product.doc.productType !== undefined &&
              product.doc.productType !== "simple" &&
              product.doc.productType !== "variable")
          ) {
            throw new CmsError("Bundle component product is unavailable.", "CONFLICT");
          }
          for (const id of component.variantIds ?? []) {
            const variant = await tx.getDocument("product_variant", id);
            if (
              !variant ||
              variant.deletedAt ||
              variant.doc.published !== true ||
              variant.doc.product !== component.productId ||
              variant.doc.isActive === false
            ) {
              throw new CmsError("Bundle component variant is unavailable.", "CONFLICT");
            }
          }
        }
        const id = "woo-bundle-" + row.sourceProductId;
        const existing = await tx.getDocument(productBundleCollection.name, id);
        const matching = await tx.queryDocuments({
          collections: [productBundleCollection.name],
          where: [{ field: "productId", op: "eq", value: row.productId, scalar: true }],
          limit: 2,
        });
        if (existing?.deletedAt || matching.items.some((item) => item.id !== id)) {
          throw new CmsError("Bundle configuration already exists.", "CONFLICT");
        }
        if (existing) {
          let current;
          try {
            current = parseProductBundleDocument(existing.doc);
          } catch {
            throw new CmsError("Existing bundle configuration is invalid.", "CONFLICT");
          }
          if (
            existing.doc.productId !== row.productId ||
            !isDeepStrictEqual(
              { ...current, minItems: current.minItems ?? 0 },
              { ...row.bundle, minItems: row.bundle.minItems ?? 0 },
            )
          ) {
            throw new CmsError(
              "Existing bundle configuration differs from the import.",
              "CONFLICT",
            );
          }
          unchanged++;
        } else {
          pending.push({ id, ...row });
        }
      }
      if (apply) {
        for (const { id, productId, bundle, sourceProductId } of pending) {
          await commitDocument(
            productBundleCollection.name,
            id,
            {
              title: "WooCommerce bundle " + sourceProductId,
              productId,
              ...bundle,
              published: false,
            },
            {
              actor,
              // This private collection disallows publishing. The staff and host grants above
              // authorize this bounded write; the collection hook forbids publication.
              ctx: systemContext("Import authorized private bundle configuration"),
              expectedRevision: 0,
              expectedPendingVersion: 0,
              summary: "Import reviewed private bundle configuration.",
            },
          );
        }
      }
      return {
        created: apply ? pending.length : 0,
        pending: pending.length,
        unchanged,
        previewToken: token(rows),
      };
    });
  }
  return [
    defineOp({
      name: "tancommercePreviewWooBundleImport",
      method: "POST",
      access: "public",
      description: "Preview private bundle configurations for draft products.",
      input: z.strictObject({ rows: imports }),
      run: ({ rows }, context) => execute(context, rows, false),
    }),
    defineOp({
      name: "tancommerceImportWooBundles",
      method: "POST",
      access: "public",
      description: "Import reviewed private bundle configurations without overwriting.",
      input: z.strictObject({ rows: imports, previewToken: z.hash("sha256") }),
      async run({ rows, previewToken }, context) {
        if (token(rows) !== previewToken) {
          throw new CmsError("Bundles differ from the preview.", "CONFLICT");
        }
        return execute(context, rows, true);
      },
    }),
  ] as const;
}
