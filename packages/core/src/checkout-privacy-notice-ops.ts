import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import { z } from "zod";
import { STAFF_ROLES } from "./access.ts";
import { storeSettingsCollection } from "./collections/index.ts";
import {
  checkoutPrivacyNoticeFromRecord,
  checkoutPrivacyNoticeSchema,
  CHECKOUT_PRIVACY_NOTICE_ID,
} from "./checkout-privacy-notice.ts";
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
    throw new CmsError(
      "Checkout privacy notice settings require a CMS staff session.",
      "FORBIDDEN",
    );
  }
  const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
  assertCollectionAccess(session, storeSettingsCollection.name, action);
  return session.user.id;
}

export function checkoutPrivacyNoticeOps() {
  return [
    defineOp({
      name: "tancommerceGetCheckoutPrivacyNotice",
      method: "GET",
      access: "public",
      description: "Read the public checkout privacy notice.",
      input: z.strictObject({}),
      async run() {
        const storage = await getStorage();
        const settings = checkoutPrivacyNoticeFromRecord(
          await storage.getDocument(storeSettingsCollection.name, CHECKOUT_PRIVACY_NOTICE_ID),
        );
        return { notice: settings.notice };
      },
    }),
    defineOp({
      name: "tancommerceGetCheckoutPrivacyNoticeSettings",
      method: "GET",
      access: "public",
      description: "Read the store checkout privacy notice as CMS staff.",
      input: z.strictObject({}),
      async run(_input, context) {
        await requireStaff(context, "read");
        const storage = await getStorage();
        return checkoutPrivacyNoticeFromRecord(
          await storage.getDocument(storeSettingsCollection.name, CHECKOUT_PRIVACY_NOTICE_ID),
        );
      },
    }),
    defineOp({
      name: "tancommerceSaveCheckoutPrivacyNoticeSettings",
      method: "POST",
      access: "public",
      description: "Save the store checkout privacy notice as CMS staff.",
      input: z.strictObject({
        notice: checkoutPrivacyNoticeSchema,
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
          throw new CmsError(
            "Checkout privacy notice settings require atomic storage.",
            "NOT_CONFIGURED",
          );
        }
        return storage.transaction(async (tx) => {
          if (!tx.lockCollection) {
            throw new CmsError(
              "Checkout privacy notice settings require collection locks.",
              "NOT_CONFIGURED",
            );
          }
          await tx.lockCollection(storeSettingsCollection.name);
          const existing = await tx.getDocument(
            storeSettingsCollection.name,
            CHECKOUT_PRIVACY_NOTICE_ID,
          );
          const current = checkoutPrivacyNoticeFromRecord(existing);
          if (current.version !== input.expectedVersion) {
            throw new CmsError(
              "Checkout privacy notice settings changed. Reload and try again.",
              "CONFLICT",
            );
          }
          await putTransactionalDocument({
            tx,
            collection: storeSettingsCollection.name,
            id: CHECKOUT_PRIVACY_NOTICE_ID,
            title: "checkout_privacy_notice",
            existing,
            expectedRevision: Number(current.version),
            document: {
              key: "checkout_privacy_notice",
              valueJson: input.notice,
              published: false,
              updatedBy: actor,
            },
          });
          return checkoutPrivacyNoticeFromRecord(
            await tx.getDocument(storeSettingsCollection.name, CHECKOUT_PRIVACY_NOTICE_ID),
          );
        });
      },
    }),
  ] as const;
}
