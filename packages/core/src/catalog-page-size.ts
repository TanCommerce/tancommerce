import { CmsError } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { IndexedDocumentRecord, StorageOps } from "@tanstack/cms-core/storage";
import {
  defaultStoreCatalogPageSize,
  parseStoreCatalogPageSize,
  STORE_CATALOG_PAGE_SIZE_SETTING_ID,
  STORE_CATALOG_PAGE_SIZE_SETTING_KEY,
} from "./catalog-page-size-schema.ts";

type SettingRecord = Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null;

export function storeCatalogPageSizeFromRecord(record: SettingRecord): number {
  if (!record || record.deletedAt) {
    return defaultStoreCatalogPageSize;
  }
  const value = parseStoreCatalogPageSize(record.doc.valueJson);
  if (record.doc.key !== STORE_CATALOG_PAGE_SIZE_SETTING_KEY || value === null) {
    throw new CmsError("Store catalog page size is invalid.", "CONFLICT");
  }
  return value;
}

/** Read the store default for catalog collections. Explicit query sizes remain independent. */
export async function loadStoreCatalogPageSize(
  storage?: Pick<StorageOps, "getDocument">,
): Promise<number> {
  const source = storage ?? (await getStorage());
  return storeCatalogPageSizeFromRecord(
    await source.getDocument("store_settings", STORE_CATALOG_PAGE_SIZE_SETTING_ID),
  );
}
