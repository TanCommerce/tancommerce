import { CmsError, defineOp, getCmsConfig } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import { getMailAdapter, noopMailAdapter } from "./mail.ts";
import { reviewCollection, storeSettingsCollection } from "./collections/index.ts";
import {
  STORE_PRODUCT_REVIEWS_ENABLED_SETTING_ID,
  STORE_PRODUCT_REVIEWS_ENABLED_SETTING_KEY,
  storeProductReviewSettingsFromRecord,
} from "./review-settings.ts";
import type { ProductReviewSettings } from "./review-settings-schema.ts";
import type { ProductReviewRequestOptions } from "./types.ts";

const readInput = z.strictObject({});
const saveInput = z.strictObject({
  enabled: z.boolean(),
  verifiedOwnersOnly: z.boolean().optional(),
  showVerifiedOwnerLabel: z.boolean().optional(),
  ratingsEnabled: z.boolean().optional(),
  ratingRequired: z.boolean().optional(),
  reviewRequestsEnabled: z.boolean().optional(),
  reviewRequestDelayDays: z.int().min(1).max(60).optional(),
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

function hasSecureReviewRequestUrl(
  options: ProductReviewRequestOptions | undefined,
  storeId: string,
) {
  if (!options || !storeId) {
    return false;
  }
  const token = "A".repeat(43);
  try {
    const url = new URL(options.urlForToken(token, storeId));
    const localHttp =
      url.protocol === "http:" && ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
    return (
      (url.protocol === "https:" || localHttp) &&
      !url.username &&
      !url.password &&
      url.hash === `#${token}`
    );
  } catch {
    return false;
  }
}

export function reviewSettingsOps(options: {
  storeId: string;
  reviewRequests?: ProductReviewRequestOptions;
}) {
  async function reviewRequestsAvailable() {
    try {
      if (
        !hasSecureReviewRequestUrl(options.reviewRequests, options.storeId) ||
        getMailAdapter() === noopMailAdapter ||
        getCmsConfig().events?.dispatch === "manual"
      ) {
        return false;
      }
      const { getStorage } = await import("@tanstack/cms-core/server");
      const storage = await getStorage();
      return Boolean(
        !storage.readOnly &&
        storage.transactionMode !== "batch" &&
        storage.transactionMode !== "composite" &&
        storage.insertEvent &&
        storage.claimEvents &&
        storage.listSchedules &&
        storage.upsertSchedule &&
        storage.dueSchedules &&
        storage.setScheduleNextRun,
      );
    } catch {
      return false;
    }
  }
  return [
    defineOp({
      name: "tancommerceGetProductReviewSettings",
      method: "GET",
      access: "public",
      description: "Read the private store-wide product review setting as CMS staff.",
      input: readInput,
      async run(_input, context) {
        await requireStaff(context, "read");
        const { assertCollectionAccess, getStorage } = await import("@tanstack/cms-core/server");
        assertCollectionAccess(context.session, reviewCollection.name, "read");
        const storage = await getStorage();
        const [record, pending] = await Promise.all([
          storage.getDocument(
            storeSettingsCollection.name,
            STORE_PRODUCT_REVIEWS_ENABLED_SETTING_ID,
          ),
          storage.queryDocuments({
            collections: [reviewCollection.name],
            where: [{ field: "status", op: "eq", value: "pending", scalar: true }],
            limit: 1,
          }),
        ]);
        const settings = storeProductReviewSettingsFromRecord(record);
        return {
          ...settings,
          revision: revisionOf(record),
          pendingReviewCount: pending.total,
          reviewRequestsAvailable: await reviewRequestsAvailable(),
        };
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
        if (input.reviewRequestsEnabled && !(await reviewRequestsAvailable())) {
          throw new CmsError(
            "Review request email requires a secure host URL, configured mail adapter, and durable CMS event scheduling.",
            "NOT_CONFIGURED",
          );
        }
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
            reviewRequestsEnabled:
              input.reviewRequestsEnabled ?? currentSettings.reviewRequestsEnabled,
            reviewRequestDelayDays:
              input.reviewRequestDelayDays ?? currentSettings.reviewRequestDelayDays,
          };
          if (
            savedSettings.reviewRequestsEnabled &&
            (!savedSettings.enabled || !savedSettings.ratingsEnabled)
          ) {
            throw new CmsError(
              "Review request email requires store reviews and star ratings to remain enabled.",
              "CONFLICT",
            );
          }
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
            reviewRequestsAvailable: await reviewRequestsAvailable(),
          };
        });
      },
    }),
  ] as const;
}
