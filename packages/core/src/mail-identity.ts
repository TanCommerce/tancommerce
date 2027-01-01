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

export const mailNotificationSettingsSchema = z.strictObject({
  customerOrderConfirmation: z.boolean(),
  customerOrderCompleted: z.boolean(),
  customerOrderNote: z.boolean(),
  customerOrderRefund: z.boolean(),
  customerBackorder: z.boolean().optional(),
  customerOrderDetails: z.boolean().optional(),
});

export const defaultMailNotificationSettings = {
  customerOrderConfirmation: true,
  customerOrderCompleted: true,
  customerOrderNote: true,
  customerOrderRefund: true,
  customerBackorder: true,
  customerOrderDetails: true,
} as const;

const hasUnsafeControlCharacters = (value: string) => {
  for (let index = 0; index < value.length; index++) {
    const codePoint = value.charCodeAt(index);
    if ((codePoint < 32 && ![9, 10, 13].includes(codePoint)) || codePoint === 127) {
      return true;
    }
  }
  return false;
};

export const mailMessageTemplateSchema = z
  .strictObject({
    subject: z
      .string()
      .trim()
      .max(200)
      .refine((value) => !/[\r\n]/.test(value), "Email subjects cannot contain line breaks."),
    additionalContent: z
      .string()
      .trim()
      .max(4000)
      .refine((value) => !hasUnsafeControlCharacters(value)),
  })
  .refine((template) => {
    const remaining = `${template.subject}\n${template.additionalContent}`.replaceAll(
      "{order_number}",
      "",
    );
    return !/[{}]/.test(remaining);
  }, "Only the {order_number} placeholder is supported.");

export const mailTemplateSettingsSchema = z.strictObject({
  customerOrderConfirmation: mailMessageTemplateSchema,
  customerOrderCompleted: mailMessageTemplateSchema,
  customerOrderNote: mailMessageTemplateSchema,
  customerOrderRefund: mailMessageTemplateSchema,
  customerBackorder: mailMessageTemplateSchema.optional(),
  customerOrderDetails: mailMessageTemplateSchema.optional(),
});

const emptyMailMessageTemplate = { subject: "", additionalContent: "" } as const;

export const defaultMailTemplateSettings = {
  customerOrderConfirmation: emptyMailMessageTemplate,
  customerOrderCompleted: emptyMailMessageTemplate,
  customerOrderNote: emptyMailMessageTemplate,
  customerOrderRefund: emptyMailMessageTemplate,
  customerBackorder: emptyMailMessageTemplate,
  customerOrderDetails: emptyMailMessageTemplate,
} as const;

const storedMailSettingsSchema = mailIdentitySchema.extend({
  notifications: mailNotificationSettingsSchema.optional(),
  templates: mailTemplateSettingsSchema.optional(),
});

export function readMailIdentity(record: Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null) {
  if (!record) {
    return {
      identity: { name: "", from: "", replyTo: "" },
      notifications: defaultMailNotificationSettings,
      templates: defaultMailTemplateSettings,
      version: "0",
    };
  }
  const revision = z.int().nonnegative().safe().safeParse(record.doc._revision);
  let value: unknown;
  try {
    value = JSON.parse(z.string().parse(record.doc.valueJson));
  } catch {
    throw new CmsError("Store mail identity is invalid.", "CONFLICT");
  }
  const settings = storedMailSettingsSchema.safeParse(value);
  if (
    record.deletedAt ||
    record.doc.key !== "mail_identity" ||
    record.doc.published !== false ||
    !revision.success ||
    !settings.success
  ) {
    throw new CmsError("Store mail identity is invalid.", "CONFLICT");
  }
  return {
    identity: {
      name: settings.data.name,
      from: settings.data.from,
      replyTo: settings.data.replyTo,
    },
    notifications: { ...defaultMailNotificationSettings, ...settings.data.notifications },
    templates: { ...defaultMailTemplateSettings, ...settings.data.templates },
    version: String(revision.data),
  };
}

export async function loadMailIdentity() {
  const storage = await getStorage();
  const settings = readMailIdentity(await storage.getDocument("store_settings", MAIL_IDENTITY_ID));
  return {
    identity: settings.identity,
    notifications: settings.notifications,
    templates: settings.templates,
  };
}
