import { CmsError } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { IndexedDocumentRecord, StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";

export const STORE_VISIBILITY_ID = "store-visibility";
export const STORE_VISIBILITY_KEY = "store_visibility";
export const storeVisibilitySchema = z.strictObject({
  mode: z.enum(["public", "coming_soon", "private"]),
  scope: z.enum(["commerce", "site"]),
});
export type StoreVisibility = z.infer<typeof storeVisibilitySchema>;

export function readStoreVisibility(
  record: Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null,
): StoreVisibility {
  if (!record) {
    return { mode: "public", scope: "commerce" };
  }
  try {
    if (
      record.deletedAt ||
      record.doc.key !== STORE_VISIBILITY_KEY ||
      record.doc.published !== false
    ) {
      throw new Error("Invalid policy");
    }
    const value: unknown = JSON.parse(z.string().parse(record.doc.valueJson));
    return storeVisibilitySchema.parse(value);
  } catch {
    throw new CmsError("Store visibility configuration is invalid.", "CONFLICT");
  }
}

export async function loadStoreVisibility(storage?: Pick<StorageOps, "getDocument">) {
  const source = storage ?? (await getStorage());
  return readStoreVisibility(await source.getDocument("store_settings", STORE_VISIBILITY_ID));
}

/**
 * Hosts must call this before serving protected routes and APIs. The preview
 * callback must verify the request against a trusted server-side identity.
 */
export async function evaluateStoreVisibility(input: {
  target: "commerce" | "site";
  authorizePreview: () => Promise<boolean> | boolean;
}) {
  const policy = await loadStoreVisibility();
  if (policy.mode === "public" || (policy.scope === "commerce" && input.target === "site")) {
    return { allowed: true as const, cacheControl: null };
  }
  let preview = false;
  try {
    preview = (await input.authorizePreview()) === true;
  } catch {
    // An unavailable identity service cannot grant preview access.
  }
  return preview
    ? { allowed: true as const, cacheControl: "private, no-store" as const }
    : {
        allowed: false as const,
        status: policy.mode === "coming_soon" ? 503 : 403,
        cacheControl: "private, no-store" as const,
      };
}
