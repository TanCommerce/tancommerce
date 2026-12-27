import { CmsError } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { IndexedDocumentRecord } from "@tanstack/cms-core/storage";
import { z } from "zod";

export const PLACEHOLDER_IMAGE_SETTING_ID = "placeholder-image";
export const placeholderImageSchema = z.union([
  z.literal(""),
  z.string().regex(/^\/api\/media\/[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/),
]);

export function placeholderImageFromRecord(
  record: Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null,
) {
  if (!record) {
    return { image: "", version: "0" };
  }
  const image = placeholderImageSchema.safeParse(record.doc.valueJson);
  const revision = z.int().nonnegative().safe().safeParse(record.doc._revision);
  if (
    record.deletedAt ||
    record.doc.key !== "placeholder_image" ||
    record.doc.published !== false ||
    !image.success ||
    !revision.success
  ) {
    throw new CmsError("Store placeholder image configuration is invalid.", "CONFLICT");
  }
  return { image: image.data, version: String(revision.data) };
}

export async function loadStorePlaceholderImage() {
  const storage = await getStorage();
  return placeholderImageFromRecord(
    await storage.getDocument("store_settings", PLACEHOLDER_IMAGE_SETTING_ID),
  ).image;
}
