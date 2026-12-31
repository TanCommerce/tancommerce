import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import { z } from "zod";
import { STAFF_ROLES } from "./access.ts";
import { storeSettingsCollection } from "./collections/index.ts";
import {
  registrationPrivacyNoticeFromRecord,
  registrationPrivacyNoticeSchema,
  REGISTRATION_PRIVACY_NOTICE_ID,
} from "./registration-privacy-notice.ts";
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
      "Registration privacy notice settings require a CMS staff session.",
      "FORBIDDEN",
    );
  }
  const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
  assertCollectionAccess(session, storeSettingsCollection.name, action);
  return session.user.id;
}

export function registrationPrivacyNoticeOps() {
  return [
    defineOp({
      name: "tancommerceGetRegistrationPrivacyNotice",
      method: "GET",
      access: "public",
      description: "Read the public registration privacy notice.",
      input: z.strictObject({}),
      async run() {
        const storage = await getStorage();
        const settings = registrationPrivacyNoticeFromRecord(
          await storage.getDocument(storeSettingsCollection.name, REGISTRATION_PRIVACY_NOTICE_ID),
        );
        return { notice: settings.notice };
      },
    }),
    defineOp({
      name: "tancommerceGetRegistrationPrivacyNoticeSettings",
      method: "GET",
      access: "public",
      description: "Read the store registration privacy notice as CMS staff.",
      input: z.strictObject({}),
      async run(_input, context) {
        await requireStaff(context, "read");
        const storage = await getStorage();
        return registrationPrivacyNoticeFromRecord(
          await storage.getDocument(storeSettingsCollection.name, REGISTRATION_PRIVACY_NOTICE_ID),
        );
      },
    }),
    defineOp({
      name: "tancommerceSaveRegistrationPrivacyNoticeSettings",
      method: "POST",
      access: "public",
      description: "Save the store registration privacy notice as CMS staff.",
      input: z.strictObject({
        notice: registrationPrivacyNoticeSchema,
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
            "Registration privacy notice settings require atomic storage.",
            "NOT_CONFIGURED",
          );
        }
        return storage.transaction(async (tx) => {
          if (!tx.lockCollection) {
            throw new CmsError(
              "Registration privacy notice settings require collection locks.",
              "NOT_CONFIGURED",
            );
          }
          await tx.lockCollection(storeSettingsCollection.name);
          const existing = await tx.getDocument(
            storeSettingsCollection.name,
            REGISTRATION_PRIVACY_NOTICE_ID,
          );
          const current = registrationPrivacyNoticeFromRecord(existing);
          if (current.version !== input.expectedVersion) {
            throw new CmsError(
              "Registration privacy notice settings changed. Reload and try again.",
              "CONFLICT",
            );
          }
          await putTransactionalDocument({
            tx,
            collection: storeSettingsCollection.name,
            id: REGISTRATION_PRIVACY_NOTICE_ID,
            title: "registration_privacy_notice",
            existing,
            expectedRevision: Number(current.version),
            document: {
              key: "registration_privacy_notice",
              valueJson: input.notice,
              published: false,
              updatedBy: actor,
            },
          });
          return registrationPrivacyNoticeFromRecord(
            await tx.getDocument(storeSettingsCollection.name, REGISTRATION_PRIVACY_NOTICE_ID),
          );
        });
      },
    }),
  ] as const;
}
