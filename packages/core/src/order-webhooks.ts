import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { defineEventHandler } from "@tanstack/cms-core";
import { signWebhook } from "@tanstack/cms-core/server";
import type { CmsEventEnvelope, EventHandlerDefinition } from "@tanstack/cms-core";
import { z } from "zod";
import { orderCollection } from "./collections/index.ts";
import { getCheckoutStorage } from "./checkout-store.ts";
import {
  acknowledgeOrderDeliveryAudit,
  claimOrderDelivery,
  finishOrderDelivery,
  orderDeliveryId,
} from "./order-webhook-delivery.ts";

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

const subscriptionSchema = z.strictObject({
  id: z.string().min(1).max(256),
  url: z.string().max(2048),
  secret: z.string().min(32).max(1024),
});

function publicHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.hash &&
      !url.port &&
      !isIP(host) &&
      !host.startsWith("[") &&
      host.includes(".") &&
      !host.endsWith(".localhost") &&
      !host.endsWith(".local") &&
      host !== "localhost"
    );
  } catch {
    return false;
  }
}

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
    subscriptions = z
      .array(subscriptionSchema)
      .max(50)
      .parse(await options.resolveSubscriptions({ storeId, orderId, topic }));
    if (
      new Set(subscriptions.map(({ id: subscriptionId }) => subscriptionId)).size !==
        subscriptions.length ||
      subscriptions.some(({ url }) => !publicHttpsUrl(url))
    ) {
      throw new Error("Invalid subscription");
    }
  } catch {
    throw new Error("Order webhook subscriptions are unavailable.");
  }
  const body = JSON.stringify({ id, topic, occurredAt, orderId });
  let failed = false;
  for (const subscription of subscriptions) {
    const deliveryId = orderDeliveryId(storeId, id, subscription.id);
    const identity = {
      storeId,
      eventId: id,
      orderId,
      occurredAt,
      subscriptionId: subscription.id,
      topic,
    };
    try {
      // A previous audit failure is recovered before another send is considered.
      for (let step = 0; step < 3; step++) {
        const claim = await claimOrderDelivery(deliveryId, identity);
        if (claim.kind === "done") {
          break;
        }
        if (claim.kind === "busy") {
          failed = true;
          break;
        }
        if (claim.kind === "audit") {
          const checkpoint = claim.checkpoint;
          await options.recordAttempt({
            storeId,
            subscriptionId: subscription.id,
            deliveryId,
            attempt: checkpoint.attempt,
            topic,
            outcome: checkpoint.state === "delivered" ? "delivered" : "failed",
            ...(checkpoint.status === undefined ? null : { status: checkpoint.status }),
          });
          await acknowledgeOrderDeliveryAudit(deliveryId, identity, checkpoint.attempt);
          continue;
        }
        const timestamp = String(Math.floor(Date.now() / 1000));
        const signature = await signWebhook(subscription.secret, timestamp, body);
        let status: number | undefined;
        try {
          const response = await options.send({
            url: subscription.url,
            headers: {
              "content-type": "application/json",
              "x-tancommerce-webhook-topic": topic,
              "x-tancommerce-webhook-delivery": deliveryId,
              "x-tancommerce-webhook-signature": signature,
              "x-tancommerce-webhook-timestamp": timestamp,
            },
            body,
            deliveryId,
          });
          if (
            Number.isInteger(response.status) &&
            response.status >= 100 &&
            response.status <= 599
          ) {
            status = response.status;
          }
        } catch {
          // Transport errors may contain private URLs or credentials.
        }
        await finishOrderDelivery(deliveryId, identity, claim.checkpoint, status);
        const delivered = status !== undefined && status >= 200 && status < 300;
        await options.recordAttempt({
          storeId,
          subscriptionId: subscription.id,
          deliveryId,
          attempt: claim.checkpoint.attempt,
          topic,
          outcome: delivered ? "delivered" : "failed",
          ...(status === undefined ? null : { status }),
        });
        await acknowledgeOrderDeliveryAudit(deliveryId, identity, claim.checkpoint.attempt);
        failed ||= !delivered;
        break;
      }
    } catch {
      // Do not expose transport, audit, or storage details to the dispatcher.
      failed = true;
    }
  }
  if (failed) {
    throw new Error("Order webhook delivery or attempt recording failed.");
  }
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
