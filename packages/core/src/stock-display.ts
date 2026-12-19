import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { commitDocument, getStorage, systemContext } from "@tanstack/cms-core/server";
import type { IndexedDocumentRecord, StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { storeSettingsCollection } from "./collections/index.ts";
import {
  defaultStockDisplaySettings,
  parseStockDisplaySettingsJson,
  stockDisplaySettingsSchema,
  STORE_STOCK_DISPLAY_SETTING_ID,
  STORE_STOCK_DISPLAY_SETTING_KEY,
} from "./stock-display-schema.ts";

type StoreStockDisplayRecord = Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null;

const readInput = z.strictObject({});
const saveInput = stockDisplaySettingsSchema.extend({ expectedRevision: z.int().nonnegative() });
const writeContext = systemContext("save authorized private stock display settings");

function invalidSettings() {
  return new CmsError("Store stock display settings are invalid.", "CONFLICT", {
    reason: "STORE_STOCK_DISPLAY_SETTINGS_INVALID",
  });
}

function unavailableSettings() {
  return new CmsError("Store stock display settings are unavailable.", "INTERNAL", {
    reason: "STORE_STOCK_DISPLAY_SETTINGS_UNAVAILABLE",
  });
}

export function storeStockDisplaySettingsFromRecord(record: StoreStockDisplayRecord) {
  if (!record || record.deletedAt) {
    return { ...defaultStockDisplaySettings, revision: 0 };
  }
  const parsed = z.object({ key: z.string(), valueJson: z.unknown() }).safeParse(record.doc);
  const settings = parseStockDisplaySettingsJson(parsed.data?.valueJson);
  const revision = z.int().nonnegative().safe().safeParse(record.doc._revision);
  if (
    !parsed.success ||
    parsed.data.key !== STORE_STOCK_DISPLAY_SETTING_KEY ||
    !settings ||
    !revision.success
  ) {
    throw invalidSettings();
  }
  return { ...settings, revision: revision.data };
}

/** Read the private store policy. Missing rows use the WooCommerce defaults. */
export async function loadStoreStockDisplaySettings(storage?: Pick<StorageOps, "getDocument">) {
  let source: Pick<StorageOps, "getDocument">;
  try {
    source = storage ?? (await getStorage());
  } catch {
    throw unavailableSettings();
  }
  try {
    return storeStockDisplaySettingsFromRecord(
      await source.getDocument(storeSettingsCollection.name, STORE_STOCK_DISPLAY_SETTING_ID),
    );
  } catch (error) {
    if (error instanceof CmsError) {
      throw error;
    }
    throw unavailableSettings();
  }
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
      "Stock display settings require an authenticated CMS staff session.",
      "FORBIDDEN",
    );
  }
  const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
  assertCollectionAccess(session, storeSettingsCollection.name, action);
  return session.user.id;
}

export function stockDisplaySettingsOps() {
  return [
    defineOp({
      name: "tancommerceGetStockDisplaySettings",
      method: "GET",
      access: "public",
      description: "Read the private store-wide stock display setting as CMS staff.",
      input: readInput,
      async run(_input, context) {
        await requireStaff(context, "read");
        const storage = await getStorage();
        return storeStockDisplaySettingsFromRecord(
          await storage.getDocument(storeSettingsCollection.name, STORE_STOCK_DISPLAY_SETTING_ID),
        );
      },
    }),
    defineOp({
      name: "tancommerceSaveStockDisplaySettings",
      method: "POST",
      access: "public",
      description: "Save the private store-wide stock display setting as CMS staff.",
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
            "Stock display settings require writable atomic storage.",
            "NOT_CONFIGURED",
          );
        }
        return storage.transaction(async (transaction) => {
          if (!transaction.lockCollection) {
            throw new CmsError(
              "Stock display settings require collection locks.",
              "NOT_CONFIGURED",
            );
          }
          await transaction.lockCollection(storeSettingsCollection.name);
          const current = await transaction.getDocument(
            storeSettingsCollection.name,
            STORE_STOCK_DISPLAY_SETTING_ID,
          );
          const currentSettings = storeStockDisplaySettingsFromRecord(current);
          if (currentSettings.revision !== input.expectedRevision) {
            throw new CmsError("Stock display settings changed. Reload and try again.", "CONFLICT");
          }
          const { expectedRevision: _expectedRevision, ...settings } = input;
          try {
            await commitDocument(
              storeSettingsCollection.name,
              STORE_STOCK_DISPLAY_SETTING_ID,
              {
                key: STORE_STOCK_DISPLAY_SETTING_KEY,
                valueJson: JSON.stringify(settings),
                published: false,
              },
              {
                actor,
                expectedRevision: currentSettings.revision,
                expectedPendingVersion: 0,
                ctx: writeContext,
              },
            );
          } catch {
            throw new CmsError("Stock display settings could not be saved safely.", "CONFLICT");
          }
          const saved = await transaction.getDocument(
            storeSettingsCollection.name,
            STORE_STOCK_DISPLAY_SETTING_ID,
          );
          return storeStockDisplaySettingsFromRecord(saved);
        });
      },
    }),
  ] as const;
}
