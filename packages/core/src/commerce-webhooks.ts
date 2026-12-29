import { createHash } from "node:crypto";
import { defineEventHandler } from "@tanstack/cms-core";
import type { CmsEventEnvelope, EventHandlerDefinition } from "@tanstack/cms-core";
import { z } from "zod";
import { couponCollection, customerCollection, productCollection } from "./collections/index.ts";
import type { OrderWebhookOptions } from "./order-webhooks.ts";
import { dispatchWebhookSubscriptions, parseWebhookSubscriptions } from "./webhook-dispatch.ts";
import { commerceWebhookTopics } from "./webhook-delivery.ts";

export type CommerceWebhookTopic = (typeof commerceWebhookTopics)[number];
export type CommerceWebhookOptions = {
  /** Enable private CMS customer record events only with an explicit customer definition. */
  customerEvents?: boolean;
  /** Authorize the event and resource for the store, including deleted resources. */
  resolveSubscriptions: (input: {
    storeId: string;
    eventId: string;
    resourceId: string;
    topic: CommerceWebhookTopic;
  }) => Promise<Array<{ id: string; url: string; secret: string }>>;
  send: OrderWebhookOptions["send"];
  recordAttempt: (input: {
    storeId: string;
    subscriptionId: string;
    deliveryId: string;
    attempt: number;
    topic: CommerceWebhookTopic;
    outcome: "delivered" | "failed";
    status?: number;
  }) => Promise<void>;
};

const topics = [
  { resource: "product", collection: productCollection.name },
  { resource: "coupon", collection: couponCollection.name },
] as const;
const customerTopic = { resource: "customer", collection: customerCollection.name } as const;
const actions = ["created", "updated", "deleted"] as const;
const eventSchema = z.object({
  id: z.string().min(1).max(256),
  documentId: z.string().min(1).max(256),
  occurredAt: z.iso.datetime(),
  collection: z.string(),
  type: z.string(),
});

export async function deliverCommerceWebhook(
  storeId: string,
  topic: CommerceWebhookTopic,
  event: Pick<CmsEventEnvelope, "id" | "documentId" | "occurredAt" | "collection" | "type">,
  options: CommerceWebhookOptions,
) {
  const parsed = eventSchema.safeParse(event);
  if (!parsed.success || !commerceWebhookTopics.includes(topic)) {
    return;
  }
  const [resource, action] = topic.split(".");
  const enabledTopics = options.customerEvents ? [...topics, customerTopic] : topics;
  const expected = enabledTopics.find((entry) => entry.resource === resource);
  if (
    !expected ||
    parsed.data.collection !== expected.collection ||
    parsed.data.type !== "document." + action
  ) {
    return;
  }
  const { id, documentId: resourceId, occurredAt } = parsed.data;
  let subscriptions: Array<{ id: string; url: string; secret: string }>;
  try {
    subscriptions = parseWebhookSubscriptions(
      await options.resolveSubscriptions({
        storeId,
        eventId: id,
        resourceId,
        topic,
      }),
    );
  } catch {
    throw new Error("Commerce webhook subscriptions are unavailable.");
  }
  await dispatchWebhookSubscriptions({
    storeId,
    eventId: id,
    topic,
    body: JSON.stringify({ id, topic, occurredAt, resourceId }),
    subscriptions,
    options,
    identityFor: (subscriptionId) => ({
      storeId,
      eventId: id,
      resourceId,
      occurredAt,
      subscriptionId,
      topic,
    }),
  });
}

export function commerceWebhookEventHandlers(
  storeId: string,
  options: CommerceWebhookOptions,
): Array<EventHandlerDefinition> {
  const suffix = createHash("sha256").update(storeId).digest("hex").slice(0, 12);
  const enabledTopics = options.customerEvents ? [...topics, customerTopic] : topics;
  return enabledTopics.flatMap(({ resource, collection }) =>
    actions.map((action) => {
      const topic: CommerceWebhookTopic = `${resource}.${action}`;
      return defineEventHandler({
        id: `tancommerce.${resource}-webhook-${action}-${suffix}`,
        on: `document.${action}`,
        collection,
        maxAttempts: 10,
        async run({ event }) {
          await deliverCommerceWebhook(storeId, topic, event, options);
        },
      });
    }),
  );
}
