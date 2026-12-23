import { z } from "zod";

export const STORE_CATALOG_PAGE_SIZE_SETTING_ID = "catalog-page-size";
export const STORE_CATALOG_PAGE_SIZE_SETTING_KEY = "catalog_page_size";
export const defaultStoreCatalogPageSize = 12;
export const storeCatalogPageSizeSchema = z.int().min(1).max(100);

export function parseStoreCatalogPageSize(value: unknown): number | null {
  if (typeof value !== "string" || !/^[1-9]\d{0,2}$/.test(value)) {
    return null;
  }
  const parsed = storeCatalogPageSizeSchema.safeParse(Number(value));
  return parsed.success ? parsed.data : null;
}
