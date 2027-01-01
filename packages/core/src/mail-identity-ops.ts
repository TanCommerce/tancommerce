import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import { z } from "zod";
import { STAFF_ROLES } from "./access.ts";
import { storeSettingsCollection } from "./collections/index.ts";
import { getMailAdapter, noopMailAdapter, storeMailIdentityEnabled } from "./mail.ts";
import {
  MAIL_IDENTITY_ID,
  mailIdentitySchema,
  mailTemplateSettingsSchema,
  mailNotificationSettingsSchema,
  readMailIdentity,
} from "./mail-identity.ts";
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
    throw new CmsError("Mail identity requires a CMS staff session.", "FORBIDDEN");
  }
  const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
  assertCollectionAccess(session, storeSettingsCollection.name, action);
  return session.user.id;
}

export function mailIdentityOps() {
  return [
    defineOp({
      name: "tancommerceGetMailIdentitySettings",
      method: "GET",
      access: "public",
      description: "Read store mail identity as CMS staff.",
      input: z.strictObject({}),
      async run(_input, context) {
        await requireStaff(context, "read");
        const storage = await getStorage();
        return {
          ...readMailIdentity(await storage.getDocument("store_settings", MAIL_IDENTITY_ID)),
          mailConfigured: getMailAdapter() !== noopMailAdapter,
          identityEnabled: storeMailIdentityEnabled(),
        };
      },
    }),
    defineOp({
      name: "tancommerceSaveMailIdentitySettings",
      method: "POST",
      access: "public",
      description: "Save store mail identity as CMS staff.",
      input: z.strictObject({
        identity: mailIdentitySchema,
        notifications: mailNotificationSettingsSchema.optional(),
        templates: mailTemplateSettingsSchema.optional(),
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
          throw new CmsError("Mail identity requires atomic storage.", "NOT_CONFIGURED");
        }
        return storage.transaction(async (tx) => {
          if (!tx.lockCollection) {
            throw new CmsError("Mail identity requires collection locks.", "NOT_CONFIGURED");
          }
          await tx.lockCollection("store_settings");
          const existing = await tx.getDocument("store_settings", MAIL_IDENTITY_ID);
          const current = readMailIdentity(existing);
          if (current.version !== input.expectedVersion) {
            throw new CmsError("Mail identity changed. Reload and try again.", "CONFLICT");
          }
          const notifications = { ...current.notifications, ...input.notifications };
          const templates = { ...current.templates, ...input.templates };
          await putTransactionalDocument({
            tx,
            collection: "store_settings",
            id: MAIL_IDENTITY_ID,
            title: "mail_identity",
            existing,
            expectedRevision: Number(current.version),
            document: {
              key: "mail_identity",
              valueJson: JSON.stringify({ ...input.identity, notifications, templates }),
              published: false,
              updatedBy: actor,
            },
          });
          return readMailIdentity(await tx.getDocument("store_settings", MAIL_IDENTITY_ID));
        });
      },
    }),
  ] as const;
}
