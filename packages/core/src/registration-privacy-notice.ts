import { CmsError } from "@tanstack/cms-core";
import type { IndexedDocumentRecord } from "@tanstack/cms-core/storage";
import { z } from "zod";

export const REGISTRATION_PRIVACY_NOTICE_ID = "registration-privacy-notice";
import { checkoutPrivacyNoticeSchema } from "./checkout-privacy-notice.ts";

export const registrationPrivacyNoticeSchema = checkoutPrivacyNoticeSchema;

export function registrationPrivacyNoticeFromRecord(
  record: Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null,
) {
  if (!record) {
    return { notice: "", version: "0" };
  }
  const notice = registrationPrivacyNoticeSchema.safeParse(record.doc.valueJson);
  const revision = z.int().nonnegative().safe().safeParse(record.doc._revision);
  if (
    record.deletedAt ||
    record.doc.key !== "registration_privacy_notice" ||
    record.doc.published !== false ||
    !notice.success ||
    !revision.success
  ) {
    throw new CmsError("Registration privacy notice configuration is invalid.", "CONFLICT");
  }
  return { notice: notice.data, version: String(revision.data) };
}
