import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { IndexedDocumentRecord } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { storeSettingsCollection } from "./collections/index.ts";
import { STAFF_ROLES } from "./access.ts";
import { putTransactionalDocument } from "./transactional-document.ts";

const settingId = "checkout-payment-selection";
const settingKey = "checkout_payment_selection_required";
type Setting = Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null;
const saveInput = z.strictObject({
  requireSelection: z.boolean(),
  expectedVersion: z.string().regex(/^(0|[1-9]\d{0,15})$/),
});

export function paymentSelectionSettings(record: Setting) {
  if (!record) {
    return { requireSelection: false, version: "0" };
  }
  const revision = z.int().nonnegative().safe().safeParse(record.doc._revision);
  if (
    record.deletedAt ||
    record.doc.key !== settingKey ||
    (record.doc.valueJson !== "yes" && record.doc.valueJson !== "no") ||
    !revision.success
  ) {
    throw new CmsError("Checkout payment selection settings are invalid.", "CONFLICT");
  }
  return { requireSelection: record.doc.valueJson === "yes", version: String(revision.data) };
}

/** Enforce explicit method selection when the merchant requires it. */
export async function assertCheckoutPaymentSelection(selected: boolean) {
  const storage = await getStorage();
  const settings = paymentSelectionSettings(
    await storage.getDocument(storeSettingsCollection.name, settingId),
  );
  if (settings.requireSelection && !selected) {
    throw new CmsError("Select an available payment method.", "BAD_REQUEST");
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
    throw new CmsError("Checkout payment settings require a CMS staff session.", "FORBIDDEN");
  }
  const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
  assertCollectionAccess(session, storeSettingsCollection.name, action);
  return session.user.id;
}

export function paymentSelectionSettingsOps() {
  return [
    defineOp({
      name: "tancommerceGetCheckoutPaymentSelection",
      method: "GET",
      access: "public",
      description: "Read whether checkout asks the shopper to select a payment method.",
      input: z.strictObject({}),
      async run() {
        const storage = await getStorage();
        const settings = paymentSelectionSettings(
          await storage.getDocument(storeSettingsCollection.name, settingId),
        );
        return { requireSelection: settings.requireSelection };
      },
    }),
    defineOp({
      name: "tancommerceGetPaymentSelectionSettings",
      method: "GET",
      access: "public",
      description: "Read checkout payment selection settings as CMS staff.",
      input: z.strictObject({}),
      async run(_input, context) {
        await requireStaff(context, "read");
        const storage = await getStorage();
        return paymentSelectionSettings(
          await storage.getDocument(storeSettingsCollection.name, settingId),
        );
      },
    }),
    defineOp({
      name: "tancommerceSavePaymentSelectionSettings",
      method: "POST",
      access: "public",
      description: "Save checkout payment selection settings as CMS staff.",
      input: saveInput,
      async run(input, context) {
        const actor = await requireStaff(context, "update");
        const storage = await getStorage();
        if (
          storage.readOnly ||
          storage.transactionMode === "batch" ||
          storage.transactionMode === "composite"
        ) {
          throw new CmsError(
            "Payment selection settings require atomic storage.",
            "NOT_CONFIGURED",
          );
        }
        return storage.transaction(async (tx) => {
          if (!tx.lockCollection) {
            throw new CmsError(
              "Payment selection settings require collection locks.",
              "NOT_CONFIGURED",
            );
          }
          await tx.lockCollection(storeSettingsCollection.name);
          const record = await tx.getDocument(storeSettingsCollection.name, settingId);
          const current = paymentSelectionSettings(record);
          if (current.version !== input.expectedVersion) {
            throw new CmsError(
              "Payment selection settings changed. Reload and try again.",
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
              valueJson: input.requireSelection ? "yes" : "no",
              published: false,
              updatedBy: actor,
            },
          });
          return paymentSelectionSettings(
            await tx.getDocument(storeSettingsCollection.name, settingId),
          );
        });
      },
    }),
  ] as const;
}
