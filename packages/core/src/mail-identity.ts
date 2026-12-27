import { CmsError } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { IndexedDocumentRecord } from "@tanstack/cms-core/storage";
import { z } from "zod";

export const MAIL_IDENTITY_ID = "mail-identity";
export const mailIdentitySchema = z
  .strictObject({
    name: z
      .string()
      .trim()
      .max(120)
      .refine((s) =>
        Array.from(s).every((character) => {
          const code = character.codePointAt(0) ?? 0;
          return code >= 32 && code !== 127 && character !== "<" && character !== ">";
        }),
      ),
    from: z.union([z.literal(""), z.email().max(254)]),
    replyTo: z.union([z.literal(""), z.email().max(254)]),
  })
  .refine((value) => !value.name || Boolean(value.from), "A sender name requires an address.");

export function readMailIdentity(record: Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null) {
  if (!record) {
    return { identity: { name: "", from: "", replyTo: "" }, version: "0" };
  }
  const revision = z.int().nonnegative().safe().safeParse(record.doc._revision);
  let value: unknown;
  try {
    value = JSON.parse(z.string().parse(record.doc.valueJson));
  } catch {
    throw new CmsError("Store mail identity is invalid.", "CONFLICT");
  }
  const identity = mailIdentitySchema.safeParse(value);
  if (
    record.deletedAt ||
    record.doc.key !== "mail_identity" ||
    record.doc.published !== false ||
    !revision.success ||
    !identity.success
  ) {
    throw new CmsError("Store mail identity is invalid.", "CONFLICT");
  }
  return { identity: identity.data, version: String(revision.data) };
}

export async function loadMailIdentity() {
  const storage = await getStorage();
  return readMailIdentity(await storage.getDocument("store_settings", MAIL_IDENTITY_ID)).identity;
}
