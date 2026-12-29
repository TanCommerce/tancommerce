import { createHash, randomUUID } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import type { DocumentIndex } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { getCheckoutStorage } from "./checkout-store.ts";
import {
  commerceWebhookDeliveryCollection,
  orderWebhookDeliveryCollection,
} from "./collections/index.ts";

const LEASE_MS = 300_000;
const commonIdentity = {
  storeId: z.string().min(1).max(256),
  eventId: z.string().min(1).max(256),
  occurredAt: z.iso.datetime(),
  subscriptionId: z.string().min(1).max(256),
};
export const commerceWebhookTopics = [
  "product.created",
  "product.updated",
  "product.deleted",
  "coupon.created",
  "coupon.updated",
  "coupon.deleted",
  "customer.created",
  "customer.updated",
  "customer.deleted",
] as const;
const identitySchema = z.union([
  z.strictObject({
    ...commonIdentity,
    orderId: z.string().min(1).max(256),
    topic: z.enum(["order.created", "order.updated"]),
  }),
  z.strictObject({
    ...commonIdentity,
    resourceId: z.string().min(1).max(256),
    topic: z.enum(commerceWebhookTopics),
  }),
]);
const checkpointSchema = z
  .strictObject({
    identity: identitySchema,
    attempt: z.int().positive(),
    state: z.enum(["sending", "delivered", "failed"]),
    lease: z.string().optional(),
    leaseUntil: z.int().positive().optional(),
    status: z.int().min(100).max(599).optional(),
    auditPending: z.boolean(),
  })
  .refine((value) => {
    if (value.state === "sending") {
      return Boolean(
        value.lease && value.leaseUntil && !value.auditPending && value.status === undefined,
      );
    }
    const success = value.status !== undefined && value.status >= 200 && value.status < 300;
    return (
      value.lease === undefined &&
      value.leaseUntil === undefined &&
      (value.state === "delivered" ? success : !success)
    );
  });
export type WebhookDeliveryIdentity = z.infer<typeof identitySchema>;
type Identity = WebhookDeliveryIdentity;
type Checkpoint = z.infer<typeof checkpointSchema>;
type Claim =
  | { kind: "audit"; checkpoint: Checkpoint }
  | { kind: "send"; checkpoint: Checkpoint }
  | { kind: "done" }
  | { kind: "busy" };
const index: DocumentIndex = {
  published: false,
  locale: "en",
  slug: null,
  title: "Order webhook delivery",
  publishAt: null,
  unpublishAt: null,
  deletedAt: null,
};

export function webhookDeliveryId(storeId: string, eventId: string, subscriptionId: string) {
  return createHash("sha256")
    .update(JSON.stringify([storeId, eventId, subscriptionId]))
    .digest("hex");
}

async function updateCheckpoint<T>(
  deliveryId: string,
  identity: Identity,
  update: (previous: Checkpoint | null) => { next?: Checkpoint; result: T },
): Promise<T> {
  const normalized = identitySchema.parse(identity);
  if (
    deliveryId !== webhookDeliveryId(identity.storeId, identity.eventId, identity.subscriptionId)
  ) {
    throw new CmsError("Webhook delivery identity is invalid.", "CONFLICT");
  }
  const storage = await getCheckoutStorage();
  const collection =
    "orderId" in normalized
      ? orderWebhookDeliveryCollection.name
      : commerceWebhookDeliveryCollection.name;
  return storage.transaction(async (tx) => {
    if (!tx.lockCollection) {
      throw new CmsError(
        "Webhook delivery requires transactional collection locks.",
        "NOT_CONFIGURED",
      );
    }
    await tx.lockCollection(collection);
    const row = await tx.getDocument(collection, deliveryId);
    if (row?.deletedAt) {
      throw new CmsError("Webhook delivery checkpoint is unavailable.", "CONFLICT");
    }
    const previous = row ? checkpointSchema.parse(row.doc.checkpoint) : null;
    if (previous && JSON.stringify(previous.identity) !== JSON.stringify(normalized)) {
      throw new CmsError("Webhook delivery identity changed.", "CONFLICT");
    }
    const { next, result } = update(previous);
    if (next) {
      const at = new Date().toISOString();
      await tx.putDocument(
        {
          collection,
          id: deliveryId,
          updatedAt: at,
          doc: {
            deliveryId,
            checkpoint: checkpointSchema.parse(next),
            published: false,
            createdAt: row?.doc.createdAt ?? at,
            updatedAt: at,
            _revision: row ? z.int().positive().parse(row.doc._revision) + 1 : 1,
          },
        },
        { ...index, title: deliveryId },
      );
    }
    return result;
  });
}

export async function claimWebhookDelivery(deliveryId: string, identity: Identity) {
  return updateCheckpoint<Claim>(deliveryId, identity, (previous) => {
    if (previous?.auditPending) {
      return { result: { kind: "audit" as const, checkpoint: previous } };
    }
    if (previous?.state === "delivered") {
      return { result: { kind: "done" as const } };
    }
    if (previous?.state === "sending" && (previous.leaseUntil ?? 0) > Date.now()) {
      return { result: { kind: "busy" as const } };
    }
    const next: Checkpoint = {
      identity,
      attempt: (previous?.attempt ?? 0) + 1,
      state: "sending",
      lease: randomUUID(),
      leaseUntil: Date.now() + LEASE_MS,
      auditPending: false,
    };
    return { next, result: { kind: "send" as const, checkpoint: next } };
  });
}

export async function finishWebhookDelivery(
  deliveryId: string,
  identity: Identity,
  claim: Checkpoint,
  status?: number,
) {
  await updateCheckpoint(deliveryId, identity, (previous) => {
    if (!previous || previous.state !== "sending" || previous.lease !== claim.lease) {
      throw new CmsError("Webhook delivery claim changed.", "CONFLICT");
    }
    const delivered = status !== undefined && status >= 200 && status < 300;
    const next: Checkpoint = {
      identity,
      attempt: previous.attempt,
      state: delivered ? "delivered" : "failed",
      auditPending: true,
      ...(status === undefined ? null : { status }),
    };
    return { next, result: undefined };
  });
}

export async function acknowledgeWebhookDeliveryAudit(
  deliveryId: string,
  identity: Identity,
  attempt: number,
) {
  await updateCheckpoint(deliveryId, identity, (previous) => {
    if (!previous || previous.attempt !== attempt || previous.state === "sending") {
      throw new CmsError("Webhook delivery audit changed.", "CONFLICT");
    }
    return { next: { ...previous, auditPending: false }, result: undefined };
  });
}
