import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import { storeSettingsCollection } from "./collections/index.ts";
import {
  STORE_PRODUCT_REVIEWS_ENABLED_SETTING_ID,
  STORE_PRODUCT_REVIEWS_ENABLED_SETTING_KEY,
  storeProductReviewSettingsFromRecord,
} from "./review-settings.ts";
import type { ProductReviewSettings } from "./review-settings-schema.ts";

const readInput = z.strictObject({});
const saveInput = z.strictObject({
  enabled: z.boolean(),
  verifiedOwnersOnly: z.boolean().optional(),
  showVerifiedOwnerLabel: z.boolean().optional(),
  ratingsEnabled: z.boolean().optional(),
  ratingRequired: z.boolean().optional(),
  expectedRevision: z.int().nonnegative(),
});
const writeContext = systemContext("save authorized private product review settings");

function revisionOf(record: { doc: { _revision?: unknown } } | null) {
  const revision = z.int().nonnegative().safeParse(record?.doc._revision);
  return revision.success ? revision.data : 0;
}

async function requireStaff(context: CmsOpContext, action: "read" | "update") {
  const { request, session } = context;
  if (
    !request ||
    !["api", "human"].includes(context.actor) ||
    session.agent ||
    !session.isAuthenticated ||
    !session.user?.id ||
    !session.role ||
    session.scope?.apiKeyId ||
    session.scope?.collections
  ) {
    throw new CmsError(
      "Product review settings require an authenticated CMS staff session.",
      "FORBIDDEN",
    );
  }
  const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
  assertCollectionAccess(session, storeSettingsCollection.name, action);
  return session.user.id;
}

export function reviewSettingsOps() {
  return [
    defineOp({
      name: "tancommerceGetProductReviewSettings",
      method: "GET",
      access: "public",
      description: "Read the private store-wide product review setting as CMS staff.",
      input: readInput,
      async run(_input, context) {
        await requireStaff(context, "read");
        const { getStorage } = await import("@tanstack/cms-core/server");
        const record = await (
          await getStorage()
        ).getDocument(storeSettingsCollection.name, STORE_PRODUCT_REVIEWS_ENABLED_SETTING_ID);
        const settings = storeProductReviewSettingsFromRecord(record);
        return { ...settings, revision: revisionOf(record) };
      },
    }),
    defineOp({
      name: "tancommerceSaveProductReviewSettings",
      method: "POST",
      access: "public",
      description: "Save the private store-wide product review setting as CMS staff.",
      input: saveInput,
      async run(input, context) {
        const actor = await requireStaff(context, "update");
        const { getStorage } = await import("@tanstack/cms-core/server");
        const storage = await getStorage();
        if (
          storage.readOnly ||
          storage.transactionMode === "batch" ||
          storage.transactionMode === "composite"
        ) {
          throw new CmsError(
            "Product review settings require writable atomic storage.",
            "NOT_CONFIGURED",
          );
        }
        return storage.transaction(async (transaction) => {
          if (!transaction.lockCollection) {
            throw new CmsError(
              "Product review settings require collection locks.",
              "NOT_CONFIGURED",
            );
          }
          await transaction.lockCollection(storeSettingsCollection.name);
          const current = await transaction.getDocument(
            storeSettingsCollection.name,
            STORE_PRODUCT_REVIEWS_ENABLED_SETTING_ID,
          );
          const currentRevision = revisionOf(current);
          if (currentRevision !== input.expectedRevision) {
            throw new CmsError(
              "Product review settings changed. Reload and try again.",
              "CONFLICT",
            );
          }
          const currentSettings = storeProductReviewSettingsFromRecord(current);
          const savedSettings: ProductReviewSettings = {
            enabled: input.enabled,
            verifiedOwnersOnly: input.verifiedOwnersOnly ?? currentSettings.verifiedOwnersOnly,
            showVerifiedOwnerLabel:
              input.showVerifiedOwnerLabel ?? currentSettings.showVerifiedOwnerLabel,
            ratingsEnabled: input.ratingsEnabled ?? currentSettings.ratingsEnabled,
            ratingRequired: input.ratingRequired ?? currentSettings.ratingRequired,
          };
          try {
            await commitDocument(
              storeSettingsCollection.name,
              STORE_PRODUCT_REVIEWS_ENABLED_SETTING_ID,
              {
                key: STORE_PRODUCT_REVIEWS_ENABLED_SETTING_KEY,
                valueJson: JSON.stringify(savedSettings),
                published: false,
              },
              {
                actor,
                expectedRevision: currentRevision,
                expectedPendingVersion: 0,
                ctx: writeContext,
              },
            );
          } catch {
            throw new CmsError("Product review settings could not be saved safely.", "CONFLICT");
          }
          const saved = await transaction.getDocument(
            storeSettingsCollection.name,
            STORE_PRODUCT_REVIEWS_ENABLED_SETTING_ID,
          );
          return {
            ...savedSettings,
            revision: revisionOf(saved),
          };
        });
      },
    }),
  ] as const;
}
