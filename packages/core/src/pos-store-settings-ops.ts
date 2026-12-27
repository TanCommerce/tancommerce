import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { commitDocument, getStorage, systemContext } from "@tanstack/cms-core/server";
import type { IndexedDocumentRecord } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { storeSettingsCollection } from "./collections/index.ts";
import {
  POS_STORE_SETTINGS_ID,
  POS_STORE_SETTINGS_KEY,
  posStoreSettingsSchema,
  readPosStoreSettings,
} from "./pos-store-settings.ts";

const writeContext = systemContext("save authorized private POS store settings");
type StoreRecord = Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null;

function revision(record: StoreRecord) {
  if (!record) {
    return 0;
  }
  const value = z.int().positive().safe().safeParse(record.doc._revision);
  if (!value.success || record.deletedAt) {
    throw new CmsError("POS store settings are invalid.", "CONFLICT");
  }
  return value.data;
}

function settings(record: StoreRecord) {
  return { settings: readPosStoreSettings(record), version: String(revision(record)) };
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
      "POS store settings require an authenticated CMS staff session.",
      "FORBIDDEN",
    );
  }
  const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
  assertCollectionAccess(session, storeSettingsCollection.name, action);
  return session.user.id;
}

export function posStoreSettingsOps() {
  return [
    defineOp({
      name: "tancommerceGetPosStoreSettings",
      method: "GET",
      access: "public",
      description: "Read private physical store and receipt settings as CMS staff.",
      input: z.strictObject({}),
      async run(_input, context) {
        await requireStaff(context, "read");
        const storage = await getStorage();
        return settings(
          await storage.getDocument(storeSettingsCollection.name, POS_STORE_SETTINGS_ID),
        );
      },
    }),
    defineOp({
      name: "tancommerceSavePosStoreSettings",
      method: "POST",
      access: "public",
      description: "Save private physical store and receipt settings as CMS staff.",
      input: z.strictObject({
        settings: posStoreSettingsSchema,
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
            "POS store settings require writable atomic storage.",
            "NOT_CONFIGURED",
          );
        }
        return storage.transaction(async (transaction) => {
          if (!transaction.lockCollection) {
            throw new CmsError("POS store settings require collection locks.", "NOT_CONFIGURED");
          }
          await transaction.lockCollection(storeSettingsCollection.name);
          const current = await transaction.getDocument(
            storeSettingsCollection.name,
            POS_STORE_SETTINGS_ID,
          );
          if (settings(current).version !== input.expectedVersion) {
            throw new CmsError("POS store settings changed. Reload and try again.", "CONFLICT");
          }
          await commitDocument(
            storeSettingsCollection.name,
            POS_STORE_SETTINGS_ID,
            {
              key: POS_STORE_SETTINGS_KEY,
              valueJson: JSON.stringify(input.settings),
              published: false,
            },
            {
              actor,
              expectedRevision: revision(current),
              expectedPendingVersion: 0,
              ctx: writeContext,
            },
          );
          const saved = await transaction.getDocument(
            storeSettingsCollection.name,
            POS_STORE_SETTINGS_ID,
          );
          if (!saved || saved.deletedAt) {
            throw new CmsError("POS store settings could not be saved safely.", "CONFLICT");
          }
          return settings(saved);
        });
      },
    }),
  ] as const;
}
