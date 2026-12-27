import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { IndexedDocumentRecord } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { storeSettingsCollection } from "./collections/index.ts";
import { STAFF_ROLES } from "./access.ts";
import {
  defaultStoreWeightUnit,
  storeWeightUnitSchema,
  STORE_WEIGHT_UNIT_SETTING_ID,
} from "./weight-unit.ts";
import { putTransactionalDocument } from "./transactional-document.ts";

const settingId = STORE_WEIGHT_UNIT_SETTING_ID;
const settingKey = "weight_unit";
type Setting = Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null;
const saveInput = z.strictObject({
  unit: storeWeightUnitSchema,
  expectedVersion: z.string().regex(/^(0|[1-9]\d{0,15})$/),
});

export function weightUnitSettings(record: Setting) {
  if (!record) {
    return { unit: defaultStoreWeightUnit, version: "0" };
  }
  const revision = z.int().nonnegative().safe().safeParse(record.doc._revision);
  if (
    record.deletedAt ||
    record.doc.key !== settingKey ||
    record.doc.published !== false ||
    !storeWeightUnitSchema.safeParse(record.doc.valueJson).success ||
    !revision.success
  ) {
    throw new CmsError("Product weight settings are invalid.", "CONFLICT");
  }
  return {
    unit: storeWeightUnitSchema.parse(record.doc.valueJson),
    version: String(revision.data),
  };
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
    throw new CmsError("Product weight settings require a CMS staff session.", "FORBIDDEN");
  }
  const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
  assertCollectionAccess(session, storeSettingsCollection.name, action);
  return session.user.id;
}

export function weightUnitSettingsOps() {
  return [
    defineOp({
      name: "tancommerceGetWeightUnitSettings",
      method: "GET",
      access: "public",
      description: "Read product weight settings as CMS staff.",
      input: z.strictObject({}),
      async run(_input, context) {
        await requireStaff(context, "read");
        const storage = await getStorage();
        return weightUnitSettings(
          await storage.getDocument(storeSettingsCollection.name, settingId),
        );
      },
    }),
    defineOp({
      name: "tancommerceSaveWeightUnitSettings",
      method: "POST",
      access: "public",
      description: "Save product weight settings as CMS staff.",
      input: saveInput,
      async run(input, context) {
        const actor = await requireStaff(context, "update");
        const storage = await getStorage();
        if (
          storage.readOnly ||
          storage.transactionMode === "batch" ||
          storage.transactionMode === "composite"
        ) {
          throw new CmsError("Product weight settings require atomic storage.", "NOT_CONFIGURED");
        }
        return storage.transaction(async (tx) => {
          if (!tx.lockCollection) {
            throw new CmsError(
              "Product weight settings require collection locks.",
              "NOT_CONFIGURED",
            );
          }
          await tx.lockCollection(storeSettingsCollection.name);
          const record = await tx.getDocument(storeSettingsCollection.name, settingId);
          const current = weightUnitSettings(record);
          if (current.version !== input.expectedVersion) {
            throw new CmsError(
              "Product weight settings changed. Reload and try again.",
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
              valueJson: input.unit,
              published: false,
              updatedBy: actor,
            },
          });
          return weightUnitSettings(await tx.getDocument(storeSettingsCollection.name, settingId));
        });
      },
    }),
  ] as const;
}
