import { isIP } from "node:net";
import { signWebhook } from "@tanstack/cms-core/server";
import { z } from "zod";
import type { OrderWebhookOptions } from "./order-webhooks.ts";
import {
  acknowledgeWebhookDeliveryAudit,
  claimWebhookDelivery,
  finishWebhookDelivery,
  webhookDeliveryId,
} from "./webhook-delivery.ts";
import type { WebhookDeliveryIdentity } from "./webhook-delivery.ts";

const subscriptionSchema = z.strictObject({
  id: z.string().min(1).max(256),
  url: z.string().max(2048),
  secret: z.string().min(32).max(1024),
});

export function publicHttpsUrl(value: string): boolean {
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

export function parseWebhookSubscriptions(value: unknown) {
  const subscriptions = z.array(subscriptionSchema).max(50).parse(value);
  if (
    new Set(subscriptions.map(({ id }) => id)).size !== subscriptions.length ||
    subscriptions.some(({ url }) => !publicHttpsUrl(url))
  ) {
    throw new Error("Invalid subscription.");
  }
  return subscriptions;
}

type DispatchOptions<Topic extends string> = {
  send: OrderWebhookOptions["send"];
  recordAttempt: (input: {
    storeId: string;
    subscriptionId: string;
    deliveryId: string;
    attempt: number;
    topic: Topic;
    outcome: "delivered" | "failed";
    status?: number;
  }) => Promise<void>;
};

export async function dispatchWebhookSubscriptions<Topic extends string>(input: {
  storeId: string;
  eventId: string;
  topic: Topic;
  body: string;
  subscriptions: Array<{ id: string; url: string; secret: string }>;
  identityFor: (subscriptionId: string) => WebhookDeliveryIdentity;
  options: DispatchOptions<Topic>;
}) {
  const { storeId, eventId: id, topic, body, subscriptions, identityFor, options } = input;
  let failed = false;
  for (const subscription of subscriptions) {
    const deliveryId = webhookDeliveryId(storeId, id, subscription.id);
    const identity = identityFor(subscription.id);
    try {
      // A previous audit failure is recovered before another send is considered.
      for (let step = 0; step < 3; step++) {
        const claim = await claimWebhookDelivery(deliveryId, identity);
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
          await acknowledgeWebhookDeliveryAudit(deliveryId, identity, checkpoint.attempt);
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
        await finishWebhookDelivery(deliveryId, identity, claim.checkpoint, status);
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
        await acknowledgeWebhookDeliveryAudit(deliveryId, identity, claim.checkpoint.attempt);
        failed ||= !delivered;
        break;
      }
    } catch {
      // Do not expose transport, audit, or storage details to the dispatcher.
      failed = true;
    }
  }
  if (failed) {
    throw new Error("Webhook delivery or attempt recording failed.");
  }
}
