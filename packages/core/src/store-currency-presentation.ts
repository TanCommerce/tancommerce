import { CmsError } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { IndexedDocumentRecord, StorageOps } from "@tanstack/cms-core/storage";
import {
  currencyPresentationSchema,
  defaultCurrencyPresentation,
  STORE_CURRENCY_PRESENTATION_ID,
  STORE_CURRENCY_PRESENTATION_KEY,
} from "./currency-presentation.ts";

type Record = Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null;

export function currencyPresentationFromRecord(record: Record) {
  if (!record || record.deletedAt) {
    return { settings: defaultCurrencyPresentation, version: "0" };
  }
  try {
    if (
      record.doc.key !== STORE_CURRENCY_PRESENTATION_KEY ||
      !Number.isSafeInteger(record.doc._revision) ||
      Number(record.doc._revision) < 0
    ) {
      throw new Error("Invalid record");
    }
    return {
      settings: currencyPresentationSchema.parse(JSON.parse(String(record.doc.valueJson))),
      version: String(record.doc._revision),
    };
  } catch {
    throw new CmsError("Store currency presentation is invalid.", "CONFLICT");
  }
}

export async function loadCurrencyPresentation(storage?: Pick<StorageOps, "getDocument">) {
  const source = storage ?? (await getStorage());
  return currencyPresentationFromRecord(
    await source.getDocument("store_settings", STORE_CURRENCY_PRESENTATION_ID),
  );
}
