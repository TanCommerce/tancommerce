import { CmsError } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import { storeSettingsCollection } from "./collections/index.ts";
import type { IndexedDocumentRecord } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { shippingContinentForCountryCode } from "./shipping-zone-continents.ts";
import { storeProfileName } from "./store-profile.ts";

export const POS_STORE_SETTINGS_ID = "pos-store-settings";
export const POS_STORE_SETTINGS_KEY = "pos_store_settings";

const text = (limit: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(limit)
    .refine(
      (value) =>
        !Array.from(value).some((character) => {
          const code = character.codePointAt(0) ?? 0;
          return code < 32 || code === 127;
        }),
    );

export const posStoreSettingsSchema = z.strictObject({
  name: storeProfileName,
  address: z.strictObject({
    line1: text(200),
    line2: text(200).optional(),
    city: text(128),
    region: text(128).optional(),
    postalCode: text(32).optional(),
    country: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{2}$/)
      .refine((country) => Boolean(shippingContinentForCountryCode(country))),
  }),
  contact: z.strictObject({
    email: z.email().max(254).optional(),
    phone: text(64).optional(),
  }),
  receiptPolicy: z.strictObject({ email: z.boolean(), print: z.boolean() }),
});

export function readPosStoreSettings(
  record: Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null,
) {
  if (!record) {
    return null;
  }
  try {
    if (
      record.deletedAt ||
      record.doc.key !== POS_STORE_SETTINGS_KEY ||
      record.doc.published !== false
    ) {
      throw new Error("Invalid POS store settings");
    }
    const value: unknown = JSON.parse(z.string().parse(record.doc.valueJson));
    return posStoreSettingsSchema.parse(value);
  } catch {
    throw new CmsError("POS store settings are invalid.", "CONFLICT");
  }
}

/** Receipt delivery uses the current private CMS store policy. */
export async function requirePosReceiptPolicy(channel: "email" | "print") {
  const storage = await getStorage();
  const settings = readPosStoreSettings(
    await storage.getDocument(storeSettingsCollection.name, POS_STORE_SETTINGS_ID),
  );
  if (!settings || !settings.receiptPolicy[channel]) {
    throw new CmsError("This POS receipt channel is disabled.", "CONFLICT", {
      reason: "POS_RECEIPT_CHANNEL_DISABLED",
    });
  }
  return settings;
}
