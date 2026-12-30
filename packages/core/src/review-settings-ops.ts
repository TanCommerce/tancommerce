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
const reviewStatus = z.enum(["pending", "approved", "rejected", "spam"]);
const reviewQueueInput = z
  .strictObject({
    status: reviewStatus.default("pending"),
    product: z.string().trim().min(1).max(256).optional(),
    rating: z.int().min(1).max(5).optional(),
    verifiedOnly: z.boolean().default(false),
    from: z.iso.date().optional(),
    through: z.iso.date().optional(),
    offset: z.int().min(0).max(10_000).default(0),
  })
  .refine(({ from, through }) => !from || !through || from <= through, {
    message: "The review date range is invalid.",
  });
const reviewQueueRow = z.object({
  product: z.string(),
  title: z.string().optional(),
  rating: z.number().optional(),
  verifiedBuyer: z.boolean().optional(),
  submittedAt: z.iso.datetime().optional().catch(undefined),
});
const reviewDecisionsInput = z
  .strictObject({
    status: reviewStatus,
    reviews: z
      .array(
        z.strictObject({
          id: z.string().min(1).max(256),
          revision: z.int().positive(),
        }),
      )
      .min(1)
      .max(25),
  })
  .refine(({ reviews }) => new Set(reviews.map(({ id }) => id)).size === reviews.length, {
    message: "Select each review only once.",
  });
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
      name: "tancommerceListProductReviewsForModeration",
      method: "GET",
      access: "public",
      description: "List product reviews for authenticated CMS staff moderation.",
      input: reviewQueueInput,
      async run(input, context) {
        await requireStaff(context, "read");
        const { assertCollectionAccess, getStorage } = await import("@tanstack/cms-core/server");
        assertCollectionAccess(context.session, reviewCollection.name, "read");
        const storage = await getStorage();
        const { status, product, rating, verifiedOnly, from, through, offset } = input;
        const end = through ? new Date(through + "T00:00:00.000Z").getTime() + 86_400_000 : null;
        const limit = 25;
        const page = await storage.queryDocuments({
          collections: [reviewCollection.name],
          where: [
            { field: "status", op: "eq", value: status, scalar: true },
            ...(product
              ? [{ field: "product", op: "eq" as const, value: product, scalar: true }]
              : []),
            ...(rating
              ? [{ field: "rating", op: "eq" as const, value: rating, scalar: true }]
              : []),
            ...(verifiedOnly
              ? [{ field: "verifiedBuyer", op: "eq" as const, value: true, scalar: true }]
              : []),
            ...(from
              ? [
                  {
                    field: "submittedAt",
                    op: "gte" as const,
                    value: from + "T00:00:00.000Z",
                    scalar: true,
                  },
                ]
              : []),
            ...(end === null
              ? []
              : [
                  {
                    field: "submittedAt",
                    op: "lt" as const,
                    value: new Date(end).toISOString(),
                    scalar: true,
                  },
                ]),
          ],
          sort: { field: "id", dir: "asc" },
          limit,
          offset,
        });
        return {
          total: page.total,
          nextOffset:
            offset + limit < page.total && offset + limit <= 10_000 ? offset + limit : null,
          reviews: page.items.map(({ id, doc }) => ({
            id,
            revision: z.int().positive().parse(doc._revision),
            ...reviewQueueRow.parse(doc),
          })),
        };
      },
    }),
    defineOp({
      name: "tancommerceModerateProductReviews",
      method: "POST",
      access: "public",
      description: "Apply staff moderation decisions to selected product reviews.",
      input: reviewDecisionsInput,
      async run({ status, reviews }, context) {
        const actor = await requireStaff(context, "read");
        const { assertCollectionAccess, getStorage } = await import("@tanstack/cms-core/server");
        const { session } = context;
        const collection = reviewCollection.name;
        assertCollectionAccess(session, collection, "read");
        assertCollectionAccess(session, collection, "update");
        assertCollectionAccess(session, collection, "publish");
        const storage = await getStorage();
        let updated = 0;
        const results: Array<{ id: string; status: "updated" | "changed" | "unavailable" }> = [];
        for (const { id, revision } of reviews) {
          const row = await storage.getDocument(collection, id);
          if (!row || row.deletedAt) {
            results.push({ id, status: "unavailable" });
            continue;
          }
          try {
            assertCollectionAccess(session, collection, "update", row.doc);
            assertCollectionAccess(session, collection, "publish", row.doc);
            if (row.doc._revision !== revision) {
              results.push({ id, status: "changed" });
              continue;
            }
            await commitDocument(
              collection,
              id,
              {
                ...row.doc,
                status,
                published: status === "approved",
              },
              {
                actor,
                session,
                expectedRevision: revision,
                expectedPendingVersion: 0,
              },
            );
            updated++;
            results.push({ id, status: "updated" });
          } catch (error) {
            if (
              !(error instanceof CmsError) ||
              !["CONFLICT", "FORBIDDEN", "UNAUTHORIZED", "NOT_FOUND"].includes(error.code)
            ) {
              throw error;
            }
            results.push({ id, status: error.code === "CONFLICT" ? "changed" : "unavailable" });
          }
        }
        return { updated, skipped: reviews.length - updated, results };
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
