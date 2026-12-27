import { CmsError } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { IndexedDocumentRecord, StorageOps } from "@tanstack/cms-core/storage";
import {
  defaultStoreWeightUnit,
  storeWeightUnitSchema,
  STORE_WEIGHT_UNIT_SETTING_ID,
} from "./weight-unit.ts";
import type { StoreWeightUnit } from "./weight-unit.ts";

export { STORE_WEIGHT_UNIT_SETTING_ID } from "./weight-unit.ts";
type StoreWeightUnitRecord = Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null;

function invalidStoreWeightUnit() {
  return new CmsError("Store weight-unit configuration is invalid.", "CONFLICT", {
    reason: "STORE_WEIGHT_UNIT_INVALID",
  });
}

function unavailableStoreWeightUnit() {
  return new CmsError("Store weight-unit configuration is unavailable.", "INTERNAL", {
    reason: "STORE_WEIGHT_UNIT_UNAVAILABLE",
  });
}

/** Resolve a saved setting record, defaulting missing or deleted settings to the WooCommerce fallback. */
export function storeWeightUnitFromRecord(record: StoreWeightUnitRecord): StoreWeightUnit {
  if (!record || record.deletedAt) {
    return defaultStoreWeightUnit;
  }
  if (record.doc.key !== "weight_unit") {
    throw invalidStoreWeightUnit();
  }
  const parsed = storeWeightUnitSchema.safeParse(record.doc.valueJson);
  if (!parsed.success) {
    throw invalidStoreWeightUnit();
  }
  return parsed.data;
}

/** Read the private store unit setting, defaulting legacy stores to WooCommerce's US-locale fallback. */
export async function loadStoreWeightUnit(
  storage?: Pick<StorageOps, "getDocument">,
): Promise<StoreWeightUnit> {
  let source: Pick<StorageOps, "getDocument">;
  try {
    source = storage ?? (await getStorage());
  } catch {
    throw unavailableStoreWeightUnit();
  }

  let record: Awaited<ReturnType<StorageOps["getDocument"]>>;
  try {
    record = await source.getDocument("store_settings", STORE_WEIGHT_UNIT_SETTING_ID);
  } catch {
    throw unavailableStoreWeightUnit();
  }
  return storeWeightUnitFromRecord(record);
}
