import { requireStripeBalanceForFulfillment } from "./stripe-dispute-accounting.ts";
import { pickupDetailsSchema } from "./shipping-pickup.ts";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { CmsError, defineOp, hasPermission } from "@tanstack/cms-core";
import type { IndexedDocumentRecord } from "@tanstack/cms-core/storage";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import { getCheckoutStorage } from "./checkout-store.ts";
import { checkoutAttemptCollection, orderCollection } from "./collections/index.ts";
import { hasMarketplaceState } from "./marketplace-state.ts";

import { readWebhookBody } from "./webhook-body.ts";

const identifier = z.string().trim().min(1).max(200);
const packageId = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const observation = z.object({
  reference: identifier,
  status: identifier,
  trackingUrl: z.url({ protocol: /^https$/ }).optional(),
});
const entrySchema = z.object({
  packageId,
  carrier: z.enum(["chowdeck-relay", "fez-delivery"]),
  reference: identifier,
  shipment: observation.optional(),
});
const ledgerSchema = z.preprocess(
  (value) =>
    value === null || value === undefined || z.strictObject({}).safeParse(value).success
      ? []
      : value,
  z.array(entrySchema).max(20),
);
const inputSchema = z.object({ orderId: identifier, packageId });
type Shipment = z.infer<typeof observation>;
type ShippingOrder = Readonly<IndexedDocumentRecord["doc"]>;
const shippingContext = systemContext("record an authorized private carrier shipment");

type OrderShippingPackage = {
  carrier: z.infer<typeof entrySchema>["carrier"];
  book: (reference: string) => Promise<Shipment | null>;
  reconcile: (reference: string) => Promise<Shipment | null>;
  track: (reference: string) => Promise<Shipment | null>;
};

export type OrderShippingConfig = {
  /** Platform staff grant for managing shipping on a settled marketplace order. */
  authorizeMarketplace?: (input: {
    request: Request;
    orderId: string;
  }) => boolean | Promise<boolean>;
  authorize: (input: { request: Request; orderId: string }) => boolean | Promise<boolean>;
  /** Resolve a configured paid-order package using only server-owned order and delivery data. */
  resolvePackage: (input: {
    orderId: string;
    order: ShippingOrder;
    packageId: string;
    carrier: OrderShippingPackage["carrier"];
    shippingAmount: number;
    currency: string;
  }) => OrderShippingPackage | null | Promise<OrderShippingPackage | null>;
};

function bookingReference(storeId: string, orderId: string, packageId: string) {
  return (
    "tc-" +
    createHash("sha256")
      .update(JSON.stringify([storeId, orderId, packageId]))
      .digest("hex")
      .slice(0, 32)
  );
}

const paidPackagePlan = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  adjustments: z.object({
    shippingPackages: z
      .array(
        z.object({
          id: packageId,
          amount: z.int().nonnegative().safe(),
          carrier: z.enum(["chowdeck-relay", "fez-delivery"]).optional(),
        }),
      )
      .max(20),
  }),
});

export type OrderShipmentPackageView = {
  id: string;
  amount: number;
  carrier?: z.infer<typeof entrySchema>["carrier"];
  booking?: z.infer<typeof entrySchema>;
};

export function readOrderShipmentPackages(value: {
  pricingSnapshot?: unknown;
  carrierShipments?: unknown;
}): Array<OrderShipmentPackageView> {
  const plan = paidPackagePlan.safeParse(value.pricingSnapshot);
  const ledger = ledgerSchema.safeParse(value.carrierShipments);
  if (!plan.success || !ledger.success) {
    return [];
  }
  return plan.data.adjustments.shippingPackages.map((parcel) => {
    const booking = ledger.data.find((entry) => entry.packageId === parcel.id);
    return { ...parcel, ...(booking ? { booking } : null) };
  });
}

const manualTrackingProjection = z.object({
  tracking: z
    .object({
      carrier: z.string().trim().min(1).max(100),
      number: z.string().trim().min(1).max(200),
      url: z
        .url({ protocol: /^https$/ })
        .max(2048)
        .optional(),
    })
    .optional(),
  voided: z.unknown().optional(),
});

export function readOrderPickup(pricingSnapshot: unknown) {
  return z
    .object({
      adjustments: z.object({ pickup: pickupDetailsSchema }),
    })
    .safeParse(pricingSnapshot).data?.adjustments.pickup;
}

export function readShopperDelivery(value: {
  pricingSnapshot?: unknown;
  carrierShipments?: unknown;
  fulfillmentLedger?: unknown;
}) {
  const pickup = readOrderPickup(value.pricingSnapshot);
  const shipments = readOrderShipmentPackages(value).flatMap(({ id, booking }) =>
    booking?.shipment
      ? [
          {
            id,
            status: booking.shipment.status,
            ...(booking.shipment.trackingUrl
              ? { trackingUrl: booking.shipment.trackingUrl }
              : null),
          },
        ]
      : [],
  );
  const manual = z.array(z.unknown()).safeParse(value.fulfillmentLedger);
  if (manual.success) {
    for (const [index, entry] of manual.data.entries()) {
      const parsed = manualTrackingProjection.safeParse(entry);
      if (!parsed.success || !parsed.data.tracking || parsed.data.voided !== undefined) {
        continue;
      }
      const { carrier, number, url } = parsed.data.tracking;
      shipments.push({
        id: `manual-fulfillment:${index}`,
        status: `Fulfilled · ${carrier} ${number}`,
        ...(url ? { trackingUrl: url } : null),
      });
    }
  }
  return {
    ...(pickup ? { pickup } : null),
    ...(shipments.length ? { shipments } : null),
  };
}

function paidPackage(value: ShippingOrder, id: string, requirePaid: boolean) {
  if (
    value.published !== false ||
    (requirePaid &&
      value.paymentStatus !== "paid" &&
      value.paymentStatus !== "no_payment_required") ||
    (requirePaid && value.fulfillmentStatus !== "ready")
  ) {
    return null;
  }
  const plan = paidPackagePlan.safeParse(value.pricingSnapshot);
  if (!plan.success) {
    return null;
  }
  const parcel = plan.data.adjustments.shippingPackages.find((entry) => entry.id === id);
  return parcel?.carrier
    ? { shippingAmount: parcel.amount, currency: plan.data.currency, carrier: parcel.carrier }
    : null;
}

export function orderShippingOps(storeId: string, config: OrderShippingConfig) {
  return (["Book", "Refresh"] as const).map((action) =>
    defineOp({
      name: `tancommerce${action}OrderShipment`,
      method: "POST",
      access: "public",
      description:
        action === "Book"
          ? "Book one eligible paid-order package."
          : "Read and reconcile carrier tracking.",
      input: inputSchema,
      async run(input, context) {
        const { orderId, packageId: id } = inputSchema.parse(input);
        if (
          !context.request ||
          !context.session.isAuthenticated ||
          context.session.agent ||
          !context.session.user?.id ||
          context.session.scope?.apiKeyId ||
          (context.session.scope?.collections &&
            !context.session.scope.collections.includes("order")) ||
          !["api", "human"].includes(context.actor) ||
          !hasPermission(context.session, "content.publish") ||
          !(await config.authorize({ request: context.request, orderId }))
        ) {
          throw new CmsError("Shipment access is denied.", "FORBIDDEN");
        }
        const storage = await getCheckoutStorage();
        const order = await storage.getDocument(orderCollection.name, orderId);
        const paid =
          order && !order.deletedAt ? paidPackage(order.doc, id, action === "Book") : null;
        if (!order || !paid) {
          throw new CmsError("The order is unavailable for shipment.", "CONFLICT");
        }
        const attemptId = identifier.safeParse(order.doc.checkoutAttemptId);
        const attempt = attemptId.success
          ? await storage.getDocument(checkoutAttemptCollection.name, attemptId.data)
          : null;
        if (!attempt || attempt.deletedAt) {
          throw new CmsError("Checkout evidence is unavailable.", "CONFLICT");
        }
        if (
          (hasMarketplaceState(order.doc) || hasMarketplaceState(attempt.doc)) &&
          !(await config.authorizeMarketplace?.({ request: context.request, orderId }))
        ) {
          throw new CmsError("Marketplace shipment access is denied.", "FORBIDDEN");
        }
        const parcel = await config.resolvePackage({
          orderId,
          order: order.doc,
          packageId: id,
          ...paid,
        });
        if (!parcel || parcel.carrier !== paid.carrier) {
          throw new CmsError("The order package is unavailable.", "CONFLICT");
        }

        const claim = await storage.transaction(async (transaction) => {
          const current = await transaction.getDocument(orderCollection.name, orderId);
          if (!current || current.deletedAt || !paidPackage(current.doc, id, action === "Book")) {
            throw new CmsError("The order is unavailable for shipment.", "CONFLICT");
          }
          const revision = z.int().positive().parse(current.doc._revision);
          if (revision !== order.doc._revision) {
            throw new CmsError("The order changed. Reload shipment details.", "CONFLICT");
          }
          const entries = ledgerSchema.parse(current.doc.carrierShipments ?? []);
          const existing = entries.find((entry) => entry.packageId === id);
          if (existing) {
            if (existing.carrier !== parcel.carrier) {
              throw new CmsError("The order package's carrier changed.", "CONFLICT");
            }
            return { entry: existing, created: false };
          }
          if (action === "Refresh") {
            throw new CmsError("The package does not have a booking reference.", "CONFLICT");
          }
          if (!hasMarketplaceState(current.doc) && !hasMarketplaceState(attempt.doc)) {
            await requireStripeBalanceForFulfillment(
              transaction,
              orderId,
              current.doc,
              attempt.doc,
            );
          }
          const entry = entrySchema.parse({
            packageId: id,
            carrier: parcel.carrier,
            reference: bookingReference(storeId, orderId, id),
          });
          await commitDocument(
            orderCollection.name,
            orderId,
            {
              ...current.doc,
              carrierShipments: ledgerSchema.parse([...entries, entry]),
              carrierShipmentReferences: shipmentReferences([...entries, entry]),
            },
            { ctx: shippingContext, expectedRevision: revision, expectedPendingVersion: 0 },
          );
          return { entry, created: true };
        });

        if (action === "Book" && !claim.created) {
          return claim.entry;
        }
        const result = claim.created
          ? await parcel.book(claim.entry.reference)
          : claim.entry.shipment
            ? await parcel.track(claim.entry.shipment.reference)
            : await parcel.reconcile(claim.entry.reference);
        const observed = observation.safeParse(result);
        if (!observed.success) {
          return claim.entry;
        }

        return saveShipmentObservation(orderId, claim.entry, observed.data);
      },
    }),
  );
}

type ShipmentEntry = z.infer<typeof entrySchema>;

function shipmentReferences(entries: ReadonlyArray<ShipmentEntry>) {
  return entries.flatMap((entry) => [
    `${entry.carrier}:${entry.reference}`,
    ...(entry.shipment ? [`${entry.carrier}:${entry.shipment.reference}`] : []),
  ]);
}

async function saveShipmentObservation(
  orderId: string,
  expected: ShipmentEntry,
  shipment: Shipment,
) {
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    const current = await transaction.getDocument(orderCollection.name, orderId);
    if (!current || current.deletedAt || current.doc.published !== false) {
      throw new CmsError("The order is unavailable for shipment.", "CONFLICT");
    }
    const entries = ledgerSchema.parse(current.doc.carrierShipments);
    const existing = entries.find((entry) => entry.packageId === expected.packageId);
    if (
      !existing ||
      existing.reference !== expected.reference ||
      existing.carrier !== expected.carrier
    ) {
      throw new CmsError("The shipment reference changed.", "CONFLICT");
    }
    if (
      JSON.stringify(existing.shipment) !== JSON.stringify(expected.shipment) ||
      JSON.stringify(existing.shipment) === JSON.stringify(shipment)
    ) {
      return existing;
    }
    const entry = { ...existing, shipment };
    const updated = entries.map((old) => (old.packageId === entry.packageId ? entry : old));
    await commitDocument(
      orderCollection.name,
      orderId,
      {
        ...current.doc,
        carrierShipments: updated,
        carrierShipmentReferences: shipmentReferences(updated),
      },
      {
        ctx: shippingContext,
        expectedRevision: z.int().positive().parse(current.doc._revision),
        expectedPendingVersion: 0,
      },
    );
    return entry;
  });
}

const relayEvent = z.object({ payload: z.object({ reference: identifier }) });
const fezEvent = z.object({ orderNumber: identifier, status: identifier });

/** Authenticate the callback, then read authoritative status from the configured carrier account. */
export async function handleShipmentWebhook(
  request: Request,
  options: {
    carrier: ShipmentEntry["carrier"];
    secret: string;
    shipping: OrderShippingConfig;
  },
): Promise<Response> {
  if (request.method !== "POST") {
    return new Response(null, { status: 405 });
  }
  if (!options.secret.trim()) {
    return new Response(null, { status: 503 });
  }
  const body = await readWebhookBody(request);
  if (body.kind !== "ok") {
    return new Response(null, { status: body.kind === "too_large" ? 413 : 400 });
  }
  const relay = options.carrier === "chowdeck-relay";
  const signature = request.headers.get(relay ? "x-chowdeck-signature" : "x-signature");
  if (!signature || !/^[a-f0-9]{64}$/i.test(signature)) {
    return new Response(null, { status: 401 });
  }
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(body.bytes));
  } catch {
    return new Response(null, { status: 400 });
  }
  let reference: string | undefined;
  let signedInput: string | Uint8Array;
  if (relay) {
    reference = relayEvent.safeParse(payload).data?.payload.reference;
    signedInput = body.bytes;
  } else {
    const event = fezEvent.safeParse(payload);
    const timestamp = request.headers.get("x-timestamp");
    if (
      !event.success ||
      !timestamp ||
      !/^\d{10}$/.test(timestamp) ||
      Math.abs(Date.now() - Number(timestamp) * 1000) > 300_000
    ) {
      return new Response(null, { status: 401 });
    }
    reference = event.data.orderNumber;
    signedInput = reference + event.data.status + timestamp;
  }
  const expected = createHmac("sha256", options.secret).update(signedInput).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) {
    return new Response(null, { status: 401 });
  }

  if (!reference) {
    return new Response(null, { status: 200 });
  }
  const storage = await getCheckoutStorage();
  const rows = await storage.queryDocuments({
    collections: [orderCollection.name],
    where: [
      { field: "carrierShipmentReferences", op: "in", value: [`${options.carrier}:${reference}`] },
    ],
    limit: 2,
  });
  const order = rows.items.length === 1 ? rows.items[0] : undefined;
  if (!order || order.deletedAt || order.doc.published !== false) {
    return new Response(null, { status: 200 });
  }
  const ledger = ledgerSchema.safeParse(order.doc.carrierShipments);
  const entry = ledger.data?.find(
    (item) =>
      item.carrier === options.carrier &&
      (item.reference === reference || item.shipment?.reference === reference),
  );
  if (!entry) {
    return new Response(null, { status: 200 });
  }
  const paid = paidPackage(order.doc, entry.packageId, false);
  if (!paid || paid.carrier !== options.carrier) {
    return new Response(null, { status: 200 });
  }
  const parcel = await options.shipping.resolvePackage({
    orderId: order.id,
    order: order.doc,
    packageId: entry.packageId,
    ...paid,
  });
  if (!parcel || parcel.carrier !== options.carrier) {
    return new Response(null, { status: 503 });
  }
  const result = observation.safeParse(await parcel.track(reference));
  if (!result.success || result.data.reference !== reference) {
    return new Response(null, { status: 503 });
  }
  await saveShipmentObservation(order.id, entry, result.data);
  return new Response(null, { status: 200 });
}
