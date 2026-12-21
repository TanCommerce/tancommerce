import { CmsError } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { IndexedDocumentRecord, StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import {
  defaultStoreWeekStartsOn,
  STORE_WEEK_START_SETTING_ID,
  STORE_WEEK_START_SETTING_KEY,
  storeWeekStartsOnSchema,
} from "./store-calendar-schema.ts";

export {
  defaultStoreWeekStartsOn,
  STORE_WEEK_START_SETTING_ID,
  STORE_WEEK_START_SETTING_KEY,
  storeWeekStartsOnSchema,
};

type StoreWeekStartRecord = Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null;

function invalidStoreCalendar() {
  return new CmsError("Store calendar configuration is invalid.", "CONFLICT", {
    reason: "STORE_CALENDAR_INVALID",
  });
}

function unavailableStoreCalendar() {
  return new CmsError("Store calendar configuration is unavailable.", "INTERNAL", {
    reason: "STORE_CALENDAR_UNAVAILABLE",
  });
}

export function storeWeekStartsOnFromRecord(record: StoreWeekStartRecord) {
  if (!record || record.deletedAt) {
    return defaultStoreWeekStartsOn;
  }
  if (record.doc.key !== STORE_WEEK_START_SETTING_KEY) {
    throw invalidStoreCalendar();
  }
  const parsed = z
    .string()
    .regex(/^[0-6]$/)
    .transform(Number)
    .pipe(storeWeekStartsOnSchema)
    .safeParse(record.doc.valueJson);
  if (!parsed.success) {
    throw invalidStoreCalendar();
  }
  return parsed.data;
}

/** Read the private store calendar preference, defaulting older stores to Monday. */
export async function loadStoreWeekStartsOn(
  storage?: Pick<StorageOps, "getDocument">,
): Promise<number> {
  let source: Pick<StorageOps, "getDocument">;
  try {
    source = storage ?? (await getStorage());
  } catch {
    throw unavailableStoreCalendar();
  }

  let record: Awaited<ReturnType<StorageOps["getDocument"]>>;
  try {
    record = await source.getDocument("store_settings", STORE_WEEK_START_SETTING_ID);
  } catch {
    throw unavailableStoreCalendar();
  }
  return storeWeekStartsOnFromRecord(record);
}
