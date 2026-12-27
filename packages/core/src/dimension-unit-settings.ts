import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { IndexedDocumentRecord } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { storeSettingsCollection } from "./collections/index.ts";
import { STAFF_ROLES } from "./access.ts";
import {
  defaultStoreDimensionUnit,
  storeDimensionUnitSchema,
  STORE_DIMENSION_UNIT_SETTING_ID,
} from "./dimension-unit.ts";
import { putTransactionalDocument } from "./transactional-document.ts";

const settingId = STORE_DIMENSION_UNIT_SETTING_ID;
const settingKey = "dimension_unit";
type Setting = Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null;
const saveInput = z.strictObject({
  unit: storeDimensionUnitSchema,
  expectedVersion: z.string().regex(/^(0|[1-9]\d{0,15})$/),
});

export function dimensionUnitSettings(record: Setting) {
  if (!record) {
    return { unit: defaultStoreDimensionUnit, version: "0" };
  }
  const revision = z.int().nonnegative().safe().safeParse(record.doc._revision);
  if (
    record.deletedAt ||
    record.doc.key !== settingKey ||
    record.doc.published !== false ||
    !storeDimensionUnitSchema.safeParse(record.doc.valueJson).success ||
    !revision.success
  ) {
    throw new CmsError("Product dimension settings are invalid.", "CONFLICT");
  }
  return {
    unit: storeDimensionUnitSchema.parse(record.doc.valueJson),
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
    throw new CmsError("Product dimension settings require a CMS staff session.", "FORBIDDEN");
  }
  const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
  assertCollectionAccess(session, storeSettingsCollection.name, action);
  return session.user.id;
}

export function dimensionUnitSettingsOps() {
  return [
    defineOp({
      name: "tancommerceGetDimensionUnitSettings",
      method: "GET",
      access: "public",
      description: "Read product dimension settings as CMS staff.",
      input: z.strictObject({}),
      async run(_input, context) {
        await requireStaff(context, "read");
        const storage = await getStorage();
        return dimensionUnitSettings(
          await storage.getDocument(storeSettingsCollection.name, settingId),
        );
      },
    }),
    defineOp({
      name: "tancommerceSaveDimensionUnitSettings",
      method: "POST",
      access: "public",
      description: "Save product dimension settings as CMS staff.",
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
            "Product dimension settings require atomic storage.",
            "NOT_CONFIGURED",
          );
        }
        return storage.transaction(async (tx) => {
          if (!tx.lockCollection) {
            throw new CmsError(
              "Product dimension settings require collection locks.",
              "NOT_CONFIGURED",
            );
          }
          await tx.lockCollection(storeSettingsCollection.name);
          const record = await tx.getDocument(storeSettingsCollection.name, settingId);
          const current = dimensionUnitSettings(record);
          if (current.version !== input.expectedVersion) {
            throw new CmsError(
              "Product dimension settings changed. Reload and try again.",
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
          return dimensionUnitSettings(
            await tx.getDocument(storeSettingsCollection.name, settingId),
          );
        });
      },
    }),
  ] as const;
}
