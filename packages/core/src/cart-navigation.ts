import { CmsError } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { IndexedDocumentRecord } from "@tanstack/cms-core/storage";
import { z } from "zod";

export const CART_NAVIGATION_SETTING_ID = "cart-navigation";

export function cartNavigationSettings(
  record: Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null,
) {
  if (!record) {
    return { redirectAfterAdd: false, version: "0" };
  }
  const value = z.enum(["yes", "no"]).safeParse(record.doc.valueJson);
  const revision = z.int().nonnegative().safe().safeParse(record.doc._revision);
  if (
    record.deletedAt ||
    record.doc.key !== "cart_redirect_after_add" ||
    record.doc.published !== false ||
    !value.success ||
    !revision.success
  ) {
    throw new CmsError("Cart navigation settings are invalid.", "CONFLICT");
  }
  return { redirectAfterAdd: value.data === "yes", version: String(revision.data) };
}

export async function loadCartNavigationSettings() {
  const storage = await getStorage();
  return cartNavigationSettings(
    await storage.getDocument("store_settings", CART_NAVIGATION_SETTING_ID),
  );
}
