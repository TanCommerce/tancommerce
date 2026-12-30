import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext, CmsSession } from "@tanstack/cms-core";
import { assertCollectionAccess, commitDocument, getStorage } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { addOnGroupCollection } from "./definition.ts";
import { addOnGroupSchema } from "./rules.ts";

export type AddOnImportAuthorization = (input: {
  session: CmsSession;
  transaction: StorageOps;
  productId: string;
  groupId: string;
}) => boolean | Promise<boolean>;

const group = addOnGroupSchema.refine(
  (value) =>
    /^woo-product-addons-[1-9]\d*$/.test(value.id) &&
    value.scope === "product" &&
    Boolean(value.productId) &&
    !value.enabled,
  "Import only disabled product groups.",
);
const groups = z
  .array(group)
  .min(1)
  .max(25)
  .refine(
    (values) =>
      new Set(values.map((value) => value.id)).size === values.length &&
      new Set(values.map((value) => value.productId)).size === values.length,
    "Group and product IDs must be distinct.",
  );
const token = (value: z.output<typeof groups>) =>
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
    throw new CmsError("Add-on import requires a CMS staff session.", "FORBIDDEN");
  }
  assertCollectionAccess(session, addOnGroupCollection.name, "read");
  assertCollectionAccess(session, addOnGroupCollection.name, "create");
  return session.user.id;
}

export function wooAddOnImportOps(authorize: AddOnImportAuthorization) {
  async function execute(context: CmsOpContext, values: z.output<typeof groups>, apply: boolean) {
    const actor = requireStaff(context);
    const storage = await getStorage();
    if (storage.readOnly || storage.transactionMode !== "atomic") {
      throw new CmsError("Add-on import requires atomic storage.", "NOT_CONFIGURED");
    }
    return storage.transaction(async (tx) => {
      if (!tx.lockCollection) {
        throw new CmsError("Add-on import requires collection locks.", "NOT_CONFIGURED");
      }
      await tx.lockCollection("product");
      await tx.lockCollection(addOnGroupCollection.name);
      const pending = [];
      let unchanged = 0;
      for (const value of values) {
        const productId = value.productId;
        if (
          !productId ||
          (await authorize({
            session: context.session,
            transaction: tx,
            productId,
            groupId: value.id,
          })) !== true
        ) {
          throw new CmsError("Product add-on import is not authorized.", "FORBIDDEN");
        }
        const product = await tx.getDocument("product", productId);
        if (!product || product.deletedAt) {
          throw new CmsError("Import product is unavailable.", "NOT_FOUND");
        }
        const existing = await tx.getDocument(addOnGroupCollection.name, value.id);
        const matching = await tx.queryDocuments({
          collections: [addOnGroupCollection.name],
          where: [{ field: "productId", op: "eq", value: productId, scalar: true }],
          limit: 2,
        });
        if (matching.items.some((item) => item.id !== value.id) || existing?.deletedAt) {
          throw new CmsError(
            "A product or group already has different add-on configuration.",
            "CONFLICT",
          );
        }
        if (existing) {
          const { id, ...fields } = value;
          const parsed = addOnGroupSchema.safeParse({
            id,
            name: existing.doc.name,
            scope: existing.doc.scope,
            productId: existing.doc.productId,
            categoryIds: existing.doc.categoryIds ?? [],
            excludeGlobal: existing.doc.excludeGlobal ?? false,
            enabled: existing.doc.enabled ?? false,
            position: existing.doc.position ?? 0,
            fields: existing.doc.fields,
          });
          if (!parsed.success || !isDeepStrictEqual(parsed.data, { id, ...fields })) {
            throw new CmsError("Existing add-on group differs from the import.", "CONFLICT");
          }
          unchanged++;
        } else {
          pending.push(value);
        }
      }
      if (apply) {
        for (const { id, ...document } of pending) {
          await commitDocument(
            addOnGroupCollection.name,
            id,
            { ...document, published: false },
            {
              actor,
              session: context.session,
              ctx: context.access,
              expectedRevision: 0,
              expectedPendingVersion: 0,
              summary: "Import reviewed disabled product add-on group.",
            },
          );
        }
      }
      return {
        created: apply ? pending.length : 0,
        pending: pending.length,
        unchanged,
        previewToken: token(values),
      };
    });
  }
  return [
    defineOp({
      name: "tancommercePreviewWooAddOnImport",
      method: "POST",
      access: "public",
      description: "Preview reviewed disabled product add-on groups.",
      input: z.strictObject({ groups }),
      run: ({ groups: values }, context) => execute(context, values, false),
    }),
    defineOp({
      name: "tancommerceImportWooAddOns",
      method: "POST",
      access: "public",
      description: "Create reviewed disabled product add-on groups without overwriting.",
      input: z.strictObject({ groups, previewToken: z.hash("sha256") }),
      async run({ groups: values, previewToken }, context) {
        if (token(values) !== previewToken) {
          throw new CmsError("Add-on groups differ from the preview.", "CONFLICT");
        }
        return execute(context, values, true);
      },
    }),
  ] as const;
}
