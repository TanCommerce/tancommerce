import { CmsError } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { IndexedDocumentRecord, StorageOps } from "@tanstack/cms-core/storage";
import {
  defaultStoreDimensionUnit,
  storeDimensionUnitSchema,
  STORE_DIMENSION_UNIT_SETTING_ID,
} from "./dimension-unit.ts";

export { STORE_DIMENSION_UNIT_SETTING_ID } from "./dimension-unit.ts";
type DimensionRecord = Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null;
type DimensionFields = { length?: unknown; width?: unknown; height?: unknown };
export type ProductDimensions = { length?: number; width?: number; height?: number };

function invalidDimensions() {
  return new CmsError("Product dimensions could not be read.", "CONFLICT", {
    reason: "PRODUCT_DIMENSIONS_INVALID",
  });
}

function dimension(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  const amount =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(amount) || amount < 0) {
    throw invalidDimensions();
  }
  return amount;
}

/** Resolve each variation measurement from its parent when the override is empty. */
export function resolveProductDimensions(
  product: DimensionFields,
  variant: DimensionFields,
): ProductDimensions {
  const result: ProductDimensions = {};
  for (const field of ["length", "width", "height"] as const) {
    const override = dimension(variant[field]);
    const value = override === undefined || override === 0 ? dimension(product[field]) : override;
    if (value !== undefined) {
      result[field] = value;
    }
  }
  return result;
}

export function storeDimensionUnitFromRecord(record: DimensionRecord) {
  if (!record) {
    return defaultStoreDimensionUnit;
  }
  const parsed = storeDimensionUnitSchema.safeParse(record.doc.valueJson);
  if (
    record.deletedAt ||
    record.doc.key !== "dimension_unit" ||
    record.doc.published !== false ||
    !parsed.success
  ) {
    throw new CmsError("Store dimension-unit configuration is invalid.", "CONFLICT", {
      reason: "STORE_DIMENSION_UNIT_INVALID",
    });
  }
  return parsed.data;
}

export async function loadStoreDimensionUnit(storage?: Pick<StorageOps, "getDocument">) {
  let record: DimensionRecord;
  try {
    const source = storage ?? (await getStorage());
    record = await source.getDocument("store_settings", STORE_DIMENSION_UNIT_SETTING_ID);
  } catch {
    throw new CmsError("Store dimension-unit configuration is unavailable.", "INTERNAL", {
      reason: "STORE_DIMENSION_UNIT_UNAVAILABLE",
    });
  }
  return storeDimensionUnitFromRecord(record);
}
