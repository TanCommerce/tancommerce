import { CmsError } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { IndexedDocumentRecord, StorageOps } from "@tanstack/cms-core/storage";
import { storeTimeZoneSchema } from "./sale-pricing.ts";

export const STORE_TIME_ZONE_SETTING_ID = "time-zone";
export const STORE_TIME_ZONE_SETTING_KEY = "time_zone";
export const defaultStoreTimeZone = "UTC";

type StoreTimeZoneRecord = Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null;

function invalidStoreTimeZone() {
  return new CmsError("Store time-zone configuration is invalid.", "CONFLICT", {
    reason: "STORE_TIME_ZONE_INVALID",
  });
}

function unavailableStoreTimeZone() {
  return new CmsError("Store time-zone configuration is unavailable.", "INTERNAL", {
    reason: "STORE_TIME_ZONE_UNAVAILABLE",
  });
}

/** Resolve the saved store time zone, defaulting legacy stores to WordPress's UTC fallback. */
export function storeTimeZoneFromRecord(record: StoreTimeZoneRecord) {
  if (!record || record.deletedAt) {
    return defaultStoreTimeZone;
  }
  if (record.doc.key !== STORE_TIME_ZONE_SETTING_KEY) {
    throw invalidStoreTimeZone();
  }
  const parsed = storeTimeZoneSchema.safeParse(record.doc.valueJson);
  if (!parsed.success) {
    throw invalidStoreTimeZone();
  }
  return parsed.data;
}

/** Read the private store time zone used to interpret merchant sale calendar dates. */
export async function loadStoreTimeZone(
  storage?: Pick<StorageOps, "getDocument">,
): Promise<string> {
  let source: Pick<StorageOps, "getDocument">;
  try {
    source = storage ?? (await getStorage());
  } catch {
    throw unavailableStoreTimeZone();
  }

  let record: Awaited<ReturnType<StorageOps["getDocument"]>>;
  try {
    record = await source.getDocument("store_settings", STORE_TIME_ZONE_SETTING_ID);
  } catch {
    throw unavailableStoreTimeZone();
  }
  return storeTimeZoneFromRecord(record);
}
