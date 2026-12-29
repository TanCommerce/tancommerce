import { createHash } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { IndexedDocumentRecord } from "@tanstack/cms-core/storage";
import { z } from "zod";
import type { CommerceWebhookOptions } from "./commerce-webhooks.ts";
import type { OrderWebhookOptions, OrderWebhookTopic } from "./order-webhooks.ts";
import { webhookSubscriptionsCollection } from "./collections/index.ts";
import { publicHttpsUrl } from "./webhook-dispatch.ts";
import { commerceWebhookTopics } from "./webhook-delivery.ts";

const allTopics = ["order.created", "order.updated", ...commerceWebhookTopics] as const;
export type ManagedWebhookTopic = (typeof allTopics)[number];
const reference = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[a-zA-Z0-9_.:/-]+$/);
const subscription = z.strictObject({
  id: z.uuid(),
  url: z.string().max(2048).refine(publicHttpsUrl, "Use a public HTTPS URL."),
  topics: z
    .array(z.enum(allTopics))
    .min(1)
    .max(allTopics.length)
    .refine((values) => new Set(values).size === values.length),
  enabled: z.boolean(),
  secretRef: reference,
});
const storedSubscriptions = z
  .array(subscription)
  .max(50)
  .refine((values) => new Set(values.map(({ id }) => id)).size === values.length);

export type ManagedWebhooksOptions = {
  /** Opt in to private customer record events only when the definition enables customers. */
  customerEvents?: boolean;
  /** Resolve an opaque host-owned vault reference, checking store and subscription ownership. */
  resolveSecret: (input: {
    storeId: string;
    subscriptionId: string;
    secretRef: string;
  }) => Promise<string>;
  /** Verify resource/event ownership and the receiver's entitlement to this topic. */
  authorizeDelivery: (input: {
    storeId: string;
    subscriptionId: string;
    resourceId: string;
    eventId?: string;
    topic: ManagedWebhookTopic;
  }) => Promise<boolean>;
  send: OrderWebhookOptions["send"];
  recordAttempt: (input: {
    storeId: string;
    subscriptionId: string;
    deliveryId: string;
    attempt: number;
    topic: ManagedWebhookTopic;
    outcome: "delivered" | "failed";
    status?: number;
  }) => Promise<void>;
};

export function managedWebhookSettingsId(storeId: string) {
  return createHash("sha256")
    .update(JSON.stringify(["webhook-subscriptions", storeId]))
    .digest("hex");
}

export function readManagedWebhookSettings(
  record: Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null,
  storeId: string,
) {
  if (!record) {
    return { version: 0, subscriptions: [] as Array<z.infer<typeof subscription>> };
  }
  const version = z.int().positive().safe().safeParse(record.doc._revision);
  const values = storedSubscriptions.safeParse(record.doc.subscriptions);
  if (
    record.deletedAt ||
    record.doc.published === true ||
    record.doc.storeId !== storeId ||
    !version.success ||
    !values.success
  ) {
    throw new CmsError("Webhook subscription settings are invalid.", "CONFLICT");
  }
  return { version: version.data, subscriptions: values.data };
}

export function managedWebhookSettingsView(
  settings: ReturnType<typeof readManagedWebhookSettings>,
) {
  return {
    version: settings.version,
    subscriptions: settings.subscriptions.map(({ id, url, topics, enabled }) => ({
      id,
      url,
      topics,
      enabled,
    })),
  };
}

export const managedWebhookInput = subscription
  .omit({ secretRef: true })
  .extend({
    secretRef: reference.optional(),
    expectedVersion: z.int().nonnegative().safe(),
  })
  .strict();

export async function resolveManagedWebhookSecret(
  options: ManagedWebhooksOptions,
  storeId: string,
  subscriptionId: string,
  secretRef: string,
) {
  try {
    return z
      .string()
      .min(32)
      .max(1024)
      .parse(await options.resolveSecret({ storeId, subscriptionId, secretRef }));
  } catch {
    throw new CmsError("Webhook secret reference is unavailable.", "NOT_CONFIGURED");
  }
}

export function managedWebhookAdapters(storeId: string, options: ManagedWebhooksOptions) {
  async function resolve(resourceId: string, topic: ManagedWebhookTopic, eventId?: string) {
    const storage = await getStorage();
    const settings = readManagedWebhookSettings(
      await storage.getDocument(
        webhookSubscriptionsCollection.name,
        managedWebhookSettingsId(storeId),
      ),
      storeId,
    );
    const results: Array<{ id: string; url: string; secret: string }> = [];
    for (const item of settings.subscriptions) {
      if (!item.enabled || !item.topics.includes(topic)) {
        continue;
      }
      const authorized = await options.authorizeDelivery({
        storeId,
        subscriptionId: item.id,
        resourceId,
        topic,
        ...(eventId === undefined ? null : { eventId }),
      });
      if (authorized !== true) {
        continue;
      }
      results.push({
        id: item.id,
        url: item.url,
        secret: await resolveManagedWebhookSecret(options, storeId, item.id, item.secretRef),
      });
    }
    return results;
  }
  const common = { send: options.send, recordAttempt: options.recordAttempt };
  return {
    order: {
      ...common,
      resolveSubscriptions: ({ orderId, topic }: { orderId: string; topic: OrderWebhookTopic }) =>
        resolve(orderId, topic),
    } satisfies OrderWebhookOptions,
    commerce: {
      ...common,
      customerEvents: options.customerEvents,
      resolveSubscriptions: ({
        resourceId,
        topic,
        eventId,
      }: Parameters<CommerceWebhookOptions["resolveSubscriptions"]>[0]) =>
        resolve(resourceId, topic, eventId),
    } satisfies CommerceWebhookOptions,
  };
}
