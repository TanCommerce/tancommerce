import { CmsError } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { IndexedDocumentRecord, StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { storeSettingsCollection } from "./collections/index.ts";
import {
  defaultStockAlertSettings,
  parseStockAlertSettingsJson,
  STORE_STOCK_ALERT_SETTING_ID,
  STORE_STOCK_ALERT_SETTING_KEY,
} from "./stock-alert-schema.ts";

type StoreStockAlertRecord = Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null;
const recordSchema = z.object({ key: z.string(), valueJson: z.unknown() });
const revisionSchema = z.int().nonnegative().safe();

function invalidSettings() {
  return new CmsError("Store stock alert settings are invalid.", "CONFLICT", {
    reason: "STORE_STOCK_ALERT_SETTINGS_INVALID",
  });
}

function unavailableSettings() {
  return new CmsError("Store stock alert settings are unavailable.", "INTERNAL", {
    reason: "STORE_STOCK_ALERT_SETTINGS_UNAVAILABLE",
  });
}

export function storeStockAlertSettingsFromRecord(record: StoreStockAlertRecord) {
  if (!record || record.deletedAt) {
    return { ...defaultStockAlertSettings, revision: 0 };
  }
  const parsed = recordSchema.safeParse(record.doc);
  const settings = parseStockAlertSettingsJson(parsed.data?.valueJson);
  const revision = revisionSchema.safeParse(record.doc._revision);
  if (
    !parsed.success ||
    parsed.data.key !== STORE_STOCK_ALERT_SETTING_KEY ||
    !settings ||
    !revision.success
  ) {
    throw invalidSettings();
  }
  return { ...settings, revision: revision.data };
}

export async function loadStoreStockAlertSettings(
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
        "Stock availability settings require transaction collection locks.",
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
    return storeStockAlertSettingsFromRecord(
      await source.getDocument(storeSettingsCollection.name, STORE_STOCK_ALERT_SETTING_ID),
    );
  } catch (error) {
    if (error instanceof CmsError) {
      throw error;
    }
    throw unavailableSettings();
  }
}

function lowStockAmountOverride(enabled: unknown, amount: unknown, source: "product" | "variant") {
  if (enabled !== true) {
    return undefined;
  }
  const parsed = z.int().nonnegative().safeParse(amount);
  if (!parsed.success) {
    throw new CmsError("The configured low-stock amount override is invalid.", "CONFLICT", {
      reason: "LOW_STOCK_AMOUNT_INVALID",
      source,
    });
  }
  return parsed.data;
}

function productLowStockAmountOverride(value: unknown) {
  if (value === undefined || value === null) {
    return undefined;
  }
  const parsed = z.object({ enabled: z.boolean(), amount: z.unknown() }).safeParse(value);
  if (!parsed.success) {
    throw new CmsError("The configured low-stock amount override is invalid.", "CONFLICT", {
      reason: "LOW_STOCK_AMOUNT_INVALID",
      source: "product",
    });
  }
  return lowStockAmountOverride(parsed.data.enabled, parsed.data.amount, "product");
}

export function resolveLowStockThreshold(
  variant: { lowStockAmountOverrideEnabled?: unknown; lowStockAmount?: unknown },
  product: { lowStockAmountOverride?: unknown },
  defaultThreshold: number,
) {
  return (
    lowStockAmountOverride(
      variant.lowStockAmountOverrideEnabled,
      variant.lowStockAmount,
      "variant",
    ) ??
    productLowStockAmountOverride(product.lowStockAmountOverride) ??
    defaultThreshold
  );
}
