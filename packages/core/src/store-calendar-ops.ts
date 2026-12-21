import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { commitDocument, getStorage, systemContext } from "@tanstack/cms-core/server";
import type { IndexedDocumentRecord } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { storeSettingsCollection } from "./collections/index.ts";
import { storeWeekStartsOnFromRecord } from "./store-calendar.ts";
import {
  STORE_WEEK_START_SETTING_ID,
  STORE_WEEK_START_SETTING_KEY,
  storeWeekStartsOnSchema,
} from "./store-calendar-schema.ts";

const readInput = z.strictObject({});
const saveInput = z.strictObject({
  weekStartsOn: storeWeekStartsOnSchema,
  expectedVersion: z.string().regex(/^(0|[1-9]\d{0,15})$/),
});
const writeContext = systemContext("save authorized private store calendar settings");

type StoreSettingRecord = Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null;

function revisionOf(record: StoreSettingRecord) {
  if (!record) {
    return 0;
  }
  const revision = z.int().nonnegative().safe().safeParse(record.doc._revision);
  if (!revision.success) {
    throw new CmsError("Store calendar configuration is invalid.", "CONFLICT", {
      reason: "STORE_CALENDAR_INVALID",
    });
  }
  return revision.data;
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
      "Store calendar settings require an authenticated CMS staff session.",
      "FORBIDDEN",
    );
  }
  const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
  assertCollectionAccess(session, storeSettingsCollection.name, action);
  return session.user.id;
}

function readSettings(record: StoreSettingRecord) {
  const weekStartsOn = storeWeekStartsOnFromRecord(record);
  return { weekStartsOn, version: String(revisionOf(record)) };
}

export function storeCalendarOps() {
  return [
    defineOp({
      name: "tancommerceGetStoreCalendarSettings",
      method: "GET",
      access: "public",
      description: "Read private store calendar settings as CMS staff.",
      input: readInput,
      async run(_input, context) {
        await requireStaff(context, "read");
        const storage = await getStorage();
        const record = await storage.getDocument(
          storeSettingsCollection.name,
          STORE_WEEK_START_SETTING_ID,
        );
        return readSettings(record);
      },
    }),
    defineOp({
      name: "tancommerceSaveStoreCalendarSettings",
      method: "POST",
      access: "public",
      description: "Save private store calendar settings as CMS staff.",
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
            "Store calendar settings require writable atomic storage.",
            "NOT_CONFIGURED",
          );
        }

        return storage.transaction(async (transaction) => {
          if (!transaction.lockCollection) {
            throw new CmsError(
              "Store calendar settings require collection locks.",
              "NOT_CONFIGURED",
            );
          }
          await transaction.lockCollection(storeSettingsCollection.name);
          const current = await transaction.getDocument(
            storeSettingsCollection.name,
            STORE_WEEK_START_SETTING_ID,
          );
          const currentSettings = readSettings(current);
          if (currentSettings.version !== input.expectedVersion) {
            throw new CmsError(
              "Store calendar settings changed. Reload and try again.",
              "CONFLICT",
            );
          }

          try {
            await commitDocument(
              storeSettingsCollection.name,
              STORE_WEEK_START_SETTING_ID,
              {
                key: STORE_WEEK_START_SETTING_KEY,
                valueJson: String(input.weekStartsOn),
                published: false,
              },
              {
                actor,
                expectedRevision: revisionOf(current),
                expectedPendingVersion: 0,
                ctx: writeContext,
              },
            );
          } catch (error) {
            if (error instanceof CmsError && error.code === "CONFLICT") {
              throw error;
            }
            throw new CmsError("Store calendar settings could not be saved safely.", "CONFLICT");
          }

          const saved = await transaction.getDocument(
            storeSettingsCollection.name,
            STORE_WEEK_START_SETTING_ID,
          );
          if (!saved || saved.deletedAt) {
            throw new CmsError("Store calendar settings could not be saved safely.", "CONFLICT");
          }
          return readSettings(saved);
        });
      },
    }),
  ] as const;
}
