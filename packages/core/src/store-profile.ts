import { CmsError } from "@tanstack/cms-core";
import type { IndexedDocumentRecord } from "@tanstack/cms-core/storage";
import { z } from "zod";

export const STORE_PROFILE_ID = "store-profile";
export const STORE_PROFILE_KEY = "store_profile";
export const storeProfileName = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine(
    (value) =>
      !Array.from(value).some((character) => {
        const code = character.codePointAt(0) ?? 0;
        return code < 32 || code === 127;
      }),
  );
export const storeProfileSettings = z.object({ name: storeProfileName });

export function readStoreProfile(record: Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null) {
  if (!record || record.deletedAt) {
    return { name: "TanCommerce" };
  }
  try {
    if (record.doc.key !== STORE_PROFILE_KEY || record.doc.published !== false) {
      throw new Error("Invalid store profile");
    }
    const value: unknown = JSON.parse(z.string().parse(record.doc.valueJson));
    return storeProfileSettings.parse(value);
  } catch {
    throw new CmsError("Store profile configuration is invalid.", "CONFLICT");
  }
}
