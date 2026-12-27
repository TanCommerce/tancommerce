import { CmsError } from "@tanstack/cms-core";
import type { IndexedDocumentRecord } from "@tanstack/cms-core/storage";
import { z } from "zod";

export const CHECKOUT_PRIVACY_NOTICE_ID = "checkout-privacy-notice";
export const checkoutPrivacyNoticeSchema = z
  .string()
  .max(2000)
  .refine(
    (value) =>
      Array.from(value).every((character) => {
        const code = character.charCodeAt(0);
        return code >= 32 ? code !== 127 : code === 9 || code === 10 || code === 13;
      }),
    "Control characters are not allowed.",
  );

export function checkoutPrivacyNoticeFromRecord(
  record: Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null,
) {
  if (!record) {
    return { notice: "", version: "0" };
  }
  const notice = checkoutPrivacyNoticeSchema.safeParse(record.doc.valueJson);
  const revision = z.int().nonnegative().safe().safeParse(record.doc._revision);
  if (
    record.deletedAt ||
    record.doc.key !== "checkout_privacy_notice" ||
    record.doc.published !== false ||
    !notice.success ||
    !revision.success
  ) {
    throw new CmsError("Checkout privacy notice configuration is invalid.", "CONFLICT");
  }
  return { notice: notice.data, version: String(revision.data) };
}
