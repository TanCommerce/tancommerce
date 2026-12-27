import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import { z } from "zod";
import { STAFF_ROLES } from "./access.ts";
import { storeSettingsCollection } from "./collections/index.ts";
import {
  orderRetentionFromRecord,
  orderRetentionPolicySchema,
  ORDER_RETENTION_ID,
} from "./order-retention.ts";
import { putTransactionalDocument } from "./transactional-document.ts";

async function requireStaff(context: CmsOpContext, action: "read" | "update") {
  const { session, request } = context;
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
    throw new CmsError("Order retention settings require a CMS staff session.", "FORBIDDEN");
  }
  const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
  assertCollectionAccess(session, storeSettingsCollection.name, action);
  return session.user.id;
}

export function orderRetentionOps() {
  return [
    defineOp({
      name: "tancommerceGetOrderRetentionSettings",
      method: "GET",
      access: "public",
      description: "Read the store order retention policy as CMS staff.",
      input: z.strictObject({}),
      async run(_input, context) {
        await requireStaff(context, "read");
        const storage = await getStorage();
        return orderRetentionFromRecord(
          await storage.getDocument(storeSettingsCollection.name, ORDER_RETENTION_ID),
        );
      },
    }),
    defineOp({
      name: "tancommerceSaveOrderRetentionSettings",
      method: "POST",
      access: "public",
      description: "Save the store order retention policy as CMS staff.",
      input: z.strictObject({
        policy: orderRetentionPolicySchema,
        expectedVersion: z.string().regex(/^(0|[1-9]\d{0,15})$/),
      }),
      async run(input, context) {
        const actor = await requireStaff(context, "update");
        const storage = await getStorage();
        if (
          storage.readOnly ||
          storage.transactionMode === "batch" ||
          storage.transactionMode === "composite"
        ) {
          throw new CmsError("Order retention settings require atomic storage.", "NOT_CONFIGURED");
        }
        return storage.transaction(async (tx) => {
          if (!tx.lockCollection) {
            throw new CmsError(
              "Order retention settings require collection locks.",
              "NOT_CONFIGURED",
            );
          }
          await tx.lockCollection(storeSettingsCollection.name);
          const existing = await tx.getDocument(storeSettingsCollection.name, ORDER_RETENTION_ID);
          const current = orderRetentionFromRecord(existing);
          if (current.version !== input.expectedVersion) {
            throw new CmsError(
              "Order retention settings changed. Reload and try again.",
              "CONFLICT",
            );
          }
          await putTransactionalDocument({
            tx,
            collection: storeSettingsCollection.name,
            id: ORDER_RETENTION_ID,
            title: "order_retention_policy",
            existing,
            expectedRevision: Number(current.version),
            document: {
              key: "order_retention_policy",
              valueJson: input.policy,
              published: false,
              updatedBy: actor,
            },
          });
          return orderRetentionFromRecord(
            await tx.getDocument(storeSettingsCollection.name, ORDER_RETENTION_ID),
          );
        });
      },
    }),
  ] as const;
}
