import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { IndexedDocumentRecord } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { storeSettingsCollection } from "./collections/index.ts";
import { STAFF_ROLES } from "./access.ts";
import { putTransactionalDocument } from "./transactional-document.ts";

const settingId = "guest-checkout";
const settingKey = "guest_checkout_enabled";
type Setting = Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null;
const saveInput = z.strictObject({
  guestCheckoutEnabled: z.boolean(),
  expectedVersion: z.string().regex(/^(0|[1-9]\d{0,15})$/),
});

export function guestCheckoutSettings(record: Setting) {
  if (!record) {
    return { guestCheckoutEnabled: true, version: "0" };
  }
  const revision = z.int().nonnegative().safe().safeParse(record.doc._revision);
  if (
    record.deletedAt ||
    record.doc.key !== settingKey ||
    record.doc.published !== false ||
    (record.doc.valueJson !== "yes" && record.doc.valueJson !== "no") ||
    !revision.success
  ) {
    throw new CmsError("Guest checkout settings are invalid.", "CONFLICT");
  }
  return { guestCheckoutEnabled: record.doc.valueJson === "yes", version: String(revision.data) };
}

/** Enforce the merchant policy using the host-resolved shopper identity. */
export async function assertGuestCheckoutAllowed(
  kind: "guest" | "account" | undefined,
  storage?: Pick<Awaited<ReturnType<typeof getStorage>>, "getDocument">,
) {
  const source = storage ?? (await getStorage());
  const settings = guestCheckoutSettings(
    await source.getDocument(storeSettingsCollection.name, settingId),
  );
  if (!settings.guestCheckoutEnabled && kind !== "account") {
    throw new CmsError("Sign in to complete checkout.", "FORBIDDEN", {
      reason: "ACCOUNT_REQUIRED",
    });
  }
}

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
    throw new CmsError("Guest checkout settings require a CMS staff session.", "FORBIDDEN");
  }
  const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
  assertCollectionAccess(session, storeSettingsCollection.name, action);
  return session.user.id;
}

export function guestCheckoutSettingsOps() {
  return [
    defineOp({
      name: "tancommerceGetGuestCheckoutSettings",
      method: "GET",
      access: "public",
      description: "Read guest checkout settings as CMS staff.",
      input: z.strictObject({}),
      async run(_input, context) {
        await requireStaff(context, "read");
        const storage = await getStorage();
        return guestCheckoutSettings(
          await storage.getDocument(storeSettingsCollection.name, settingId),
        );
      },
    }),
    defineOp({
      name: "tancommerceSaveGuestCheckoutSettings",
      method: "POST",
      access: "public",
      description: "Save guest checkout settings as CMS staff.",
      input: saveInput,
      async run(input, context) {
        const actor = await requireStaff(context, "update");
        const storage = await getStorage();
        if (
          storage.readOnly ||
          storage.transactionMode === "batch" ||
          storage.transactionMode === "composite"
        ) {
          throw new CmsError("Guest checkout settings require atomic storage.", "NOT_CONFIGURED");
        }
        return storage.transaction(async (tx) => {
          if (!tx.lockCollection) {
            throw new CmsError(
              "Guest checkout settings require collection locks.",
              "NOT_CONFIGURED",
            );
          }
          await tx.lockCollection(storeSettingsCollection.name);
          const record = await tx.getDocument(storeSettingsCollection.name, settingId);
          const current = guestCheckoutSettings(record);
          if (current.version !== input.expectedVersion) {
            throw new CmsError(
              "Guest checkout settings changed. Reload and try again.",
              "CONFLICT",
            );
          }
          await putTransactionalDocument({
            tx,
            collection: storeSettingsCollection.name,
            id: settingId,
            title: settingKey,
            existing: record,
            expectedRevision: Number(current.version),
            document: {
              key: settingKey,
              valueJson: input.guestCheckoutEnabled ? "yes" : "no",
              published: false,
              updatedBy: actor,
            },
          });
          return guestCheckoutSettings(
            await tx.getDocument(storeSettingsCollection.name, settingId),
          );
        });
      },
    }),
  ] as const;
}
