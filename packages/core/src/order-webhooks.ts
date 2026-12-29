import { createHash } from "node:crypto";
import { defineEventHandler } from "@tanstack/cms-core";
import type { CmsEventEnvelope, EventHandlerDefinition } from "@tanstack/cms-core";
import { z } from "zod";
import { orderCollection } from "./collections/index.ts";
import { getCheckoutStorage } from "./checkout-store.ts";
import { dispatchWebhookSubscriptions, parseWebhookSubscriptions } from "./webhook-dispatch.ts";

export type OrderWebhookTopic = "order.created" | "order.updated";

export type OrderWebhookOptions = {
  /** Resolve only subscriptions authorized for this store and order. Secrets stay in the host. */
  resolveSubscriptions: (input: {
    storeId: string;
    orderId: string;
    topic: OrderWebhookTopic;
  }) => Promise<Array<{ id: string; url: string; secret: string }>>;
  /** The host must enforce public-network DNS resolution, TLS and no redirects. */
  send: (input: {
    url: string;
    headers: Record<string, string>;
    body: string;
    deliveryId: string;
  }) => Promise<{ status: number }>;
  recordAttempt: (input: {
    storeId: string;
    subscriptionId: string;
    deliveryId: string;
    /** Deduplicate audit records by delivery ID and attempt number. */
    attempt: number;
    topic: OrderWebhookTopic;
    outcome: "delivered" | "failed";
    status?: number;
  }) => Promise<void>;
};

/** Deliver a minimal event through the host's configured, restricted egress transport. */
export async function deliverOrderWebhook(
  storeId: string,
  topic: OrderWebhookTopic,
  event: Pick<CmsEventEnvelope, "id" | "documentId" | "occurredAt">,
  options: OrderWebhookOptions,
): Promise<void> {
  const identity = z
    .object({
      id: z.string().min(1).max(256),
      documentId: z.string().min(1).max(256),
      occurredAt: z.iso.datetime(),
    })
    .safeParse(event);
  if (!identity.success) {
    return;
  }
  const { id, documentId: orderId, occurredAt } = identity.data;
  const storage = await getCheckoutStorage();
  const order = await storage.getDocument(orderCollection.name, orderId);
  if (
    !order ||
    order.deletedAt ||
    order.doc.published === true ||
    order.doc.checkoutAttemptId !== orderId
  ) {
    return;
  }

  let subscriptions: Array<{ id: string; url: string; secret: string }>;
  try {
    subscriptions = parseWebhookSubscriptions(
      await options.resolveSubscriptions({ storeId, orderId, topic }),
    );
  } catch {
    throw new Error("Order webhook subscriptions are unavailable.");
  }
  await dispatchWebhookSubscriptions({
    storeId,
    eventId: id,
    topic,
    body: JSON.stringify({ id, topic, occurredAt, orderId }),
    subscriptions,
    options,
    identityFor: (subscriptionId) => ({
      storeId,
      eventId: id,
      orderId,
      occurredAt,
      subscriptionId,
      topic,
    }),
  });
}

export function orderWebhookEventHandlers(
  storeId: string,
  options: OrderWebhookOptions,
): Array<EventHandlerDefinition> {
  const suffix = createHash("sha256").update(storeId).digest("hex").slice(0, 12);
  return (["created", "updated"] as const).map((action) =>
    defineEventHandler({
      id: `tancommerce.order-webhook-${action}-${suffix}`,
      on: action === "created" ? "document.created" : "document.updated",
      collection: orderCollection.name,
      maxAttempts: 10,
      async run({ event }) {
        await deliverOrderWebhook(
          storeId,
          action === "created" ? "order.created" : "order.updated",
          event,
          options,
        );
      },
    }),
  );
}
