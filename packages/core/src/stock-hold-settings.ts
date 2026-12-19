import { CmsError } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { IndexedDocumentRecord, StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { storeSettingsCollection } from "./collections/index.ts";
import {
  defaultStockHoldSettings,
  parseStockHoldSettingsJson,
  STORE_STOCK_HOLD_SETTING_ID,
  STORE_STOCK_HOLD_SETTING_KEY,
} from "./stock-hold-schema.ts";

type StoreStockHoldRecord = Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null;
const recordSchema = z.object({ key: z.string(), valueJson: z.unknown() });
const revisionSchema = z.int().nonnegative().safe();

function invalidSettings() {
  return new CmsError("Store stock hold settings are invalid.", "CONFLICT", {
    reason: "STORE_STOCK_HOLD_SETTINGS_INVALID",
  });
}

function unavailableSettings() {
  return new CmsError("Store stock hold settings are unavailable.", "INTERNAL", {
    reason: "STORE_STOCK_HOLD_SETTINGS_UNAVAILABLE",
  });
}

export function storeStockHoldSettingsFromRecord(record: StoreStockHoldRecord) {
  if (!record || record.deletedAt) {
    return { ...defaultStockHoldSettings, revision: 0 };
  }
  const parsed = recordSchema.safeParse(record.doc);
  const settings = parseStockHoldSettingsJson(parsed.data?.valueJson);
  const revision = revisionSchema.safeParse(record.doc._revision);
  if (
    !parsed.success ||
    parsed.data.key !== STORE_STOCK_HOLD_SETTING_KEY ||
    !settings ||
    !revision.success
  ) {
    throw invalidSettings();
  }
  return { ...settings, revision: revision.data };
}

export async function loadStoreStockHoldSettings(
  transaction?: Pick<StorageOps, "getDocument" | "lockCollection">,
) {
  let source: Pick<StorageOps, "getDocument" | "lockCollection">;
  try {
    source = transaction ?? (await getStorage());
  } catch {
    throw unavailableSettings();
  }
  if (transaction) {
    if (!transaction.lockCollection) {
      throw new CmsError(
        "Stock hold policy requires transaction collection locks.",
        "NOT_CONFIGURED",
      );
    }
    try {
      await transaction.lockCollection(storeSettingsCollection.name);
    } catch {
      throw unavailableSettings();
    }
  }
  try {
    return storeStockHoldSettingsFromRecord(
      await source.getDocument(storeSettingsCollection.name, STORE_STOCK_HOLD_SETTING_ID),
    );
  } catch (error) {
    if (error instanceof CmsError) {
      throw error;
    }
    throw unavailableSettings();
  }
}
