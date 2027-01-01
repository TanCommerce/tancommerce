import { CmsError } from "@tanstack/cms-core";
import { defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { commitDocument, getStorage, systemContext } from "@tanstack/cms-core/server";
import type { IndexedDocumentRecord } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { storeSettingsCollection } from "./collections/index.ts";
import { parseStripeSubscriptionReminderPolicy } from "./stripe-subscription-reminders.ts";
import type { StripeSubscriptionReminderPolicy } from "./stripe-subscription-reminders.ts";

export const STRIPE_SUBSCRIPTION_REMINDER_SETTINGS_ID = "stripe-subscription-reminder-settings";
export const STRIPE_SUBSCRIPTION_REMINDER_SETTINGS_KEY = "stripe_subscription_reminder_settings";
export type StripeSubscriptionReminderSettings = {
  policy: StripeSubscriptionReminderPolicy;
  ukCoolingOffEnabled: boolean;
  version: string;
};
const writeContext = systemContext("save authorized Stripe subscription reminder settings");
type StoreRecord = Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null;

function revision(record: StoreRecord) {
  if (!record) {
    return 0;
  }
  const parsed = z.int().positive().safeParse(record.doc._revision);
  if (!parsed.success || record.deletedAt) {
    throw new CmsError("Stripe subscription reminder settings are invalid.", "CONFLICT");
  }
  return parsed.data;
}

export function readStripeSubscriptionReminderSettings(record: StoreRecord) {
  if (!record) {
    return {
      policy: {} satisfies StripeSubscriptionReminderPolicy,
      ukCoolingOffEnabled: false,
      version: "0",
    };
  }
  try {
    if (
      record.deletedAt ||
      record.doc.key !== STRIPE_SUBSCRIPTION_REMINDER_SETTINGS_KEY ||
      record.doc.published !== false
    ) {
      throw new Error("Invalid Stripe subscription reminder settings");
    }
    const value: unknown = JSON.parse(z.string().parse(record.doc.valueJson));
    const wrapped = z
      .strictObject({
        policy: z.unknown(),
        ukCoolingOffEnabled: z.boolean().optional(),
      })
      .safeParse(value);
    return {
      policy: parseStripeSubscriptionReminderPolicy(wrapped.success ? wrapped.data.policy : value),
      ukCoolingOffEnabled: wrapped.success ? (wrapped.data.ukCoolingOffEnabled ?? false) : false,
      version: String(revision(record)),
    };
  } catch {
    throw new CmsError("Stripe subscription reminder settings are invalid.", "CONFLICT");
  }
}

/** Use merchant policy when present; retain server policy until a merchant saves one. */
export async function loadStripeSubscriptionReminderPolicy() {
  const storage = await getStorage();
  const record = await storage.getDocument(
    storeSettingsCollection.name,
    STRIPE_SUBSCRIPTION_REMINDER_SETTINGS_ID,
  );
  return record ? readStripeSubscriptionReminderSettings(record).policy : null;
}

export async function loadStripeSubscriptionReminderSettings() {
  const storage = await getStorage();
  const record = await storage.getDocument(
    storeSettingsCollection.name,
    STRIPE_SUBSCRIPTION_REMINDER_SETTINGS_ID,
  );
  return readStripeSubscriptionReminderSettings(record);
}

async function requireStaff(context: CmsOpContext, action: "read" | "update") {
  const { request, session } = context;
  if (
    !request ||
    !["api", "human"].includes(context.actor) ||
    session.agent ||
    !session.isAuthenticated ||
    !session.user?.id ||
    !session.role ||
    session.scope?.apiKeyId ||
    session.scope?.collections
  ) {
    throw new CmsError(
      "Reminder settings require an authenticated CMS staff session.",
      "FORBIDDEN",
    );
  }
  const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
  assertCollectionAccess(session, storeSettingsCollection.name, action);
  return session.user.id;
}

export function stripeSubscriptionReminderSettingsOps() {
  return [
    defineOp({
      name: "tancommerceGetStripeSubscriptionReminderSettings",
      method: "GET",
      access: "public",
      description: "Read private Stripe subscription reminder policy as CMS staff.",
      input: z.strictObject({}),
      async run(_input, context) {
        await requireStaff(context, "read");
        const storage = await getStorage();
        return readStripeSubscriptionReminderSettings(
          await storage.getDocument(
            storeSettingsCollection.name,
            STRIPE_SUBSCRIPTION_REMINDER_SETTINGS_ID,
          ),
        );
      },
    }),
    defineOp({
      name: "tancommerceSaveStripeSubscriptionReminderSettings",
      method: "POST",
      access: "public",
      description: "Save private Stripe subscription reminder policy as CMS staff.",
      input: z.strictObject({
        policy: z.unknown(),
        ukCoolingOffEnabled: z.boolean().default(false),
        expectedVersion: z.string().regex(/^(0|[1-9]\d{0,15})$/),
      }),
      async run(input, context) {
        const actor = await requireStaff(context, "update");
        const policy = parseStripeSubscriptionReminderPolicy(input.policy);
        const storage = await getStorage();
        if (
          storage.readOnly ||
          storage.transactionMode === "batch" ||
          storage.transactionMode === "composite"
        ) {
          throw new CmsError(
            "Reminder settings require writable atomic storage.",
            "NOT_CONFIGURED",
          );
        }
        return storage.transaction(async (transaction) => {
          if (!transaction.lockCollection) {
            throw new CmsError("Reminder settings require collection locks.", "NOT_CONFIGURED");
          }
          await transaction.lockCollection(storeSettingsCollection.name);
          const current = await transaction.getDocument(
            storeSettingsCollection.name,
            STRIPE_SUBSCRIPTION_REMINDER_SETTINGS_ID,
          );
          if (readStripeSubscriptionReminderSettings(current).version !== input.expectedVersion) {
            throw new CmsError("Reminder settings changed. Reload and try again.", "CONFLICT");
          }
          await commitDocument(
            storeSettingsCollection.name,
            STRIPE_SUBSCRIPTION_REMINDER_SETTINGS_ID,
            {
              key: STRIPE_SUBSCRIPTION_REMINDER_SETTINGS_KEY,
              valueJson: JSON.stringify({ policy, ukCoolingOffEnabled: input.ukCoolingOffEnabled }),
              published: false,
            },
            {
              actor,
              expectedRevision: revision(current),
              expectedPendingVersion: 0,
              ctx: writeContext,
            },
          );
          return readStripeSubscriptionReminderSettings(
            await transaction.getDocument(
              storeSettingsCollection.name,
              STRIPE_SUBSCRIPTION_REMINDER_SETTINGS_ID,
            ),
          );
        });
      },
    }),
  ] as const;
}
