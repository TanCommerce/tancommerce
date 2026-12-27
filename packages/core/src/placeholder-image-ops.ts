import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import { z } from "zod";
import { STAFF_ROLES } from "./access.ts";
import { storeSettingsCollection } from "./collections/index.ts";
import {
  placeholderImageFromRecord,
  placeholderImageSchema,
  PLACEHOLDER_IMAGE_SETTING_ID,
} from "./placeholder-image.ts";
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
    throw new CmsError("Placeholder image settings require a CMS staff session.", "FORBIDDEN");
  }
  const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
  assertCollectionAccess(session, storeSettingsCollection.name, action);
  return session.user.id;
}

export function placeholderImageOps() {
  return [
    defineOp({
      name: "tancommerceGetPlaceholderImageSettings",
      method: "GET",
      access: "public",
      description: "Read the store placeholder image as CMS staff.",
      input: z.strictObject({}),
      async run(_input, context) {
        await requireStaff(context, "read");
        const storage = await getStorage();
        return placeholderImageFromRecord(
          await storage.getDocument(storeSettingsCollection.name, PLACEHOLDER_IMAGE_SETTING_ID),
        );
      },
    }),
    defineOp({
      name: "tancommerceSavePlaceholderImageSettings",
      method: "POST",
      access: "public",
      description: "Save the store placeholder image as CMS staff.",
      input: z.strictObject({
        image: placeholderImageSchema,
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
          throw new CmsError("Placeholder settings require atomic storage.", "NOT_CONFIGURED");
        }
        return storage.transaction(async (tx) => {
          if (!tx.lockCollection) {
            throw new CmsError("Placeholder settings require collection locks.", "NOT_CONFIGURED");
          }
          await tx.lockCollection(storeSettingsCollection.name);
          const existing = await tx.getDocument(
            storeSettingsCollection.name,
            PLACEHOLDER_IMAGE_SETTING_ID,
          );
          const current = placeholderImageFromRecord(existing);
          if (current.version !== input.expectedVersion) {
            throw new CmsError("Placeholder settings changed. Reload and try again.", "CONFLICT");
          }
          await putTransactionalDocument({
            tx,
            collection: storeSettingsCollection.name,
            id: PLACEHOLDER_IMAGE_SETTING_ID,
            title: "placeholder_image",
            existing,
            expectedRevision: Number(current.version),
            document: {
              key: "placeholder_image",
              valueJson: input.image,
              published: false,
              updatedBy: actor,
            },
          });
          return placeholderImageFromRecord(
            await tx.getDocument(storeSettingsCollection.name, PLACEHOLDER_IMAGE_SETTING_ID),
          );
        });
      },
    }),
  ] as const;
}
