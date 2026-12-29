import { readShopperDelivery } from "./order-shipping.ts";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  commitDocument,
  enqueueEvent,
  kickDispatch,
  systemContext,
} from "@tanstack/cms-core/server";
import { z } from "zod";
import type { JsonValue } from "@tanstack/cms-core";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { getCheckoutStorage } from "./checkout-store.ts";
import { hasCapturedOrderPayment } from "./order-payment-state.ts";
import { getMailAdapter, noopMailAdapter } from "./mail.ts";
import { createStripeCheckoutClient } from "./payment-provider/stripe-provider.ts";
import type { GuestOrderRecoveryOptions } from "./types.ts";

const requests = "guest_order_recovery_request";
const links = "guest_order_recovery_link";
const grants = "guest_order_recovery_grant";
const orders = "order";
const context = systemContext("deliver and redeem a scoped guest order credential");
const cookieName = "__Host-tancommerce-recovery";
const minute = 60_000;
const opaqueToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const requestState = z.object({
  orderReference: z.string(),
  emailDigest: z.hash("sha256"),
  createdAt: z.int(),
  delivery: z.enum(["pending", "sent", "ineligible"]),
  linkId: z.string().optional(),
});
const linkState = z.object({
  orderReference: z.string(),
  requestId: z.string(),
  expiresAt: z.int(),
  redeemedAt: z.int().optional(),
  revokedAt: z.int().optional(),
});
const grantState = z.object({ orderReference: z.string(), issuedAt: z.int(), expiresAt: z.int() });
const headers = { "cache-control": "private, no-store", "referrer-policy": "no-referrer" };
const invalidMessage = { message: "This recovery link is invalid or expired." };
const genericMessage = { message: "If the order is eligible, a recovery link will be sent." };

type Doc = NonNullable<
  Awaited<ReturnType<Awaited<ReturnType<typeof getCheckoutStorage>>["getDocument"]>>
>["doc"];

function write(collection: string, id: string, recovery: JsonValue, previous?: Doc) {
  return commitDocument(
    collection,
    id,
    { recovery, published: false },
    {
      ctx: context,
      actor: "tancommerce-recovery",
      expectedRevision: previous ? z.int().positive().parse(previous._revision) : 0,
      expectedPendingVersion: 0,
    },
  );
}

function digest(options: GuestOrderRecoveryOptions, kind: string, secret: string) {
  return createHmac("sha256", options.lookupKey)
    .update(JSON.stringify([options.origin, kind, secret]))
    .digest("hex");
}

function enabled(options: GuestOrderRecoveryOptions) {
  const origin = URL.parse(options.origin);
  return (
    origin?.protocol === "https:" &&
    origin.origin === options.origin &&
    options.lookupKey.length >= 32
  );
}

function isRecoverableGuestOrder(doc: unknown) {
  const order = z
    .object({ amount: z.int().nonnegative(), status: z.string(), paymentStatus: z.string() })
    .safeParse(doc);
  return (
    order.success &&
    (hasCapturedOrderPayment(order.data.paymentStatus) ||
      (order.data.amount === 0 &&
        order.data.status === "processing" &&
        order.data.paymentStatus === "no_payment_required"))
  );
}

function reply(data: JsonValue, status = 200) {
  return Response.json(data, { status, headers });
}

async function requestRecovery(request: Request, options: GuestOrderRecoveryOptions) {
  const input = z
    .strictObject({ orderReference: z.string().trim().min(1).max(150), email: z.email().max(254) })
    .safeParse(await request.json().catch(() => null));
  if (!input.success) {
    return reply({ message: "Enter an order reference and valid email." }, 400);
  }
  const { orderReference, email } = input.data;
  const emailDigest = digest(options, "email", email.toLowerCase());
  const now = Date.now();
  const bucket = Math.floor(now / (5 * minute));
  const requestId = digest(
    options,
    "request",
    JSON.stringify([orderReference, emailDigest, bucket]),
  );
  const storage = await getCheckoutStorage();
  await storage.transaction(async (tx) => {
    if (await tx.getDocument(requests, requestId)) {
      return;
    }
    const recovery = { orderReference, emailDigest, createdAt: now, delivery: "pending" };
    await write(requests, requestId, recovery);
    const eventId = await enqueueEvent(tx, {
      type: "tancommerce.guest-order-recovery.requested",
      documentId: requestId,
      actor: "tancommerce-recovery",
      occurredAt: new Date(now).toISOString(),
      payload: { requestId },
    });
    if (!eventId) {
      throw new Error("Guest recovery outbox is unavailable.");
    }
  });
  kickDispatch();
  return reply(genericMessage, 202);
}

async function verifiedGuestEmail(orderReference: string) {
  const storage = await getCheckoutStorage();
  const order = await storage.getDocument(orders, orderReference);
  if (
    !order ||
    order.deletedAt ||
    order.doc.shopperKind !== "guest" ||
    !isRecoverableGuestOrder(order.doc)
  ) {
    return null;
  }
  const saved = z.email().safeParse(order.doc.customerEmail);
  if (saved.success) {
    return saved.data;
  }
  const attempt = await storage.getDocument("checkout_attempt", orderReference);
  const evidence = z
    .object({
      stripeAccountId: z.string().min(1),
      stripeSessionId: z.string().min(1),
      stripeSessionOptions: z.object({ livemode: z.boolean() }),
    })
    .safeParse(attempt?.doc);
  if (!evidence.success) {
    return null;
  }
  const stripe = createStripeCheckoutClient();
  const expected = evidence.data;
  if (
    stripe.livemode !== expected.stripeSessionOptions.livemode ||
    (await stripe.accountId()) !== expected.stripeAccountId
  ) {
    return null;
  }
  const session = await stripe.retrieveSession(expected.stripeSessionId);
  const intent =
    typeof session.payment_intent === "string"
      ? session.payment_intent
      : session.payment_intent?.id;
  if (
    session.id !== expected.stripeSessionId ||
    session.mode !== "payment" ||
    session.livemode !== stripe.livemode ||
    session.payment_status !== "paid" ||
    intent !== order.doc.stripePaymentIntentId ||
    session.amount_total !== order.doc.amount ||
    session.currency?.toUpperCase() !== order.doc.currency
  ) {
    return null;
  }
  const email = z.email().safeParse(session.customer_details?.email);
  if (!email.success) {
    throw new Error("Guest checkout email is unavailable.");
  }
  await storage.transaction(async (tx) => {
    const latest = await tx.getDocument(orders, orderReference);
    if (
      !latest ||
      latest.deletedAt ||
      latest.doc.shopperKind !== "guest" ||
      !isRecoverableGuestOrder(latest.doc)
    ) {
      return;
    }
    if (!latest.doc.customerEmail) {
      await commitDocument(
        orders,
        orderReference,
        { ...latest.doc, customerEmail: email.data },
        {
          ctx: context,
          actor: "tancommerce-recovery",
          expectedRevision: z.int().positive().parse(latest.doc._revision),
          expectedPendingVersion: 0,
        },
      );
    }
  });
  return email.data;
}

export async function deliverGuestOrderRecovery(
  payload: unknown,
  options: GuestOrderRecoveryOptions,
) {
  const parsed = z.object({ requestId: z.hash("sha256") }).safeParse(payload);
  if (!parsed.success || !enabled(options)) {
    return;
  }
  const { requestId } = parsed.data;
  try {
    const storage = await getCheckoutStorage();
    const saved = await storage.getDocument(requests, requestId);
    if (!saved || saved.deletedAt) {
      return;
    }
    const initial = requestState.parse(saved.doc.recovery);
    if (initial.delivery !== "pending") {
      return;
    }
    const email = await verifiedGuestEmail(initial.orderReference);
    const eligible =
      email &&
      timingSafeEqual(
        Buffer.from(initial.emailDigest, "hex"),
        Buffer.from(digest(options, "email", email.toLowerCase()), "hex"),
      );
    const token = randomBytes(32).toString("base64url");
    const linkId = digest(options, "link", token);
    const issued = await storage.transaction(async (tx) => {
      const row = await tx.getDocument(requests, requestId);
      if (!row || row.deletedAt) {
        return false;
      }
      const current = requestState.parse(row.doc.recovery);
      if (current.delivery !== "pending") {
        return false;
      }
      if (!eligible) {
        await write(requests, requestId, { ...current, delivery: "ineligible" }, row.doc);
        return false;
      }
      if (current.linkId) {
        const previous = await tx.getDocument(links, current.linkId);
        if (previous && !previous.deletedAt) {
          const link = linkState.parse(previous.doc.recovery);
          if (link.redeemedAt) {
            return false;
          }
          await write(links, current.linkId, { ...link, revokedAt: Date.now() }, previous.doc);
        }
      }
      await write(links, linkId, {
        requestId,
        orderReference: current.orderReference,
        expiresAt: Date.now() + 15 * minute,
      });
      await write(requests, requestId, { ...current, linkId }, row.doc);
      return true;
    });
    if (!issued || !email) {
      return;
    }
    const adapter = getMailAdapter();
    if (adapter === noopMailAdapter) {
      throw new Error("Guest recovery mail adapter is unavailable.");
    }
    const url = new URL("/checkout/recovery", options.origin);
    url.hash = token;
    await adapter.send({
      to: email,
      subject: "Recover your order",
      text: `Open this link to confirm your order recovery. It expires in 15 minutes.\n\n${url.href}`,
    });
    await storage.transaction(async (tx) => {
      const row = await tx.getDocument(requests, requestId);
      if (!row || row.deletedAt) {
        return;
      }
      const current = requestState.parse(row.doc.recovery);
      if (current.linkId === linkId) {
        await write(requests, requestId, { ...current, delivery: "sent" }, row.doc);
      }
    });
  } catch {
    // The outbox records this error. Provider error bodies can carry the recipient or link.
    throw new Error("Guest order recovery could not be delivered.");
  }
}

async function redeem(request: Request, options: GuestOrderRecoveryOptions) {
  const parsed = z
    .strictObject({ token: opaqueToken })
    .safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return reply(invalidMessage, 400);
  }
  const linkId = digest(options, "link", parsed.data.token);
  const storage = await getCheckoutStorage();
  const token = randomBytes(32).toString("base64url");
  const granted = await storage.transaction(async (tx) => {
    const row = await tx.getDocument(links, linkId);
    if (!row || row.deletedAt) {
      return false;
    }
    const link = linkState.parse(row.doc.recovery);
    const now = Date.now();
    if (link.redeemedAt || link.revokedAt || link.expiresAt <= now) {
      return false;
    }
    await write(links, linkId, { ...link, redeemedAt: now }, row.doc);
    await write(grants, digest(options, "grant", token), {
      orderReference: link.orderReference,
      issuedAt: now,
      expiresAt: now + 30 * minute,
    });
    return true;
  });
  if (!granted) {
    return reply(invalidMessage, 400);
  }
  return new Response(null, {
    status: 303,
    headers: {
      ...headers,
      location: "/checkout/recovery/order",
      "set-cookie": `${cookieName}=${token}; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=1800`,
    },
  });
}

/** Resolve the private order covered by this request's short-lived recovery cookie. */
export async function readRecoveredGuestOrder(
  transaction: StorageOps,
  request: Request,
  options: GuestOrderRecoveryOptions,
) {
  const parsed = opaqueToken.safeParse(
    request.headers.get("cookie")?.match(/(?:^|;\s*)__Host-tancommerce-recovery=([^;]+)/)?.[1],
  );
  if (
    !enabled(options) ||
    getMailAdapter() === noopMailAdapter ||
    request.method !== "GET" ||
    !parsed.success
  ) {
    return null;
  }
  const row = await transaction.getDocument(grants, digest(options, "grant", parsed.data));
  const grant = grantState.safeParse(row?.doc.recovery);
  if (!row || row.deletedAt || !grant.success || grant.data.expiresAt <= Date.now()) {
    return null;
  }
  const order = await transaction.getDocument(orders, grant.data.orderReference);
  if (
    !order ||
    order.deletedAt ||
    order.doc.published === true ||
    !isRecoverableGuestOrder(order.doc) ||
    order.doc.shopperKind !== "guest"
  ) {
    return null;
  }
  return order;
}

async function readOrder(request: Request, options: GuestOrderRecoveryOptions) {
  const storage = await getCheckoutStorage();
  const { listRecoveredOrderDownloads } = await import("./download-entitlements.ts");
  return storage.transaction(async (tx) => {
    const order = await readRecoveredGuestOrder(tx, request, options);
    if (!order) {
      return reply({ message: "No recovered order is available." }, 404);
    }
    const view = z
      .object({
        amount: z.int().nonnegative(),
        currency: z.string(),
        fulfillmentStatus: z.enum(["ready", "exception"]),
        items: z.array(
          z
            .object({
              variantId: z.string(),
              shopperHidden: z.literal(true).optional(),
              quantity: z.int().positive(),
              backorderedQuantity: z.int().positive().optional(),
              unitAmount: z.int().nonnegative(),
            })
            .refine(
              (item) =>
                item.backorderedQuantity === undefined || item.backorderedQuantity <= item.quantity,
            ),
        ),
      })
      .parse(order.doc);
    const downloads = await listRecoveredOrderDownloads(tx, order);
    return reply({
      orderReference: order.id,
      ...view,
      items: view.items
        .filter((item) => !item.shopperHidden)
        .map(({ shopperHidden: _hidden, ...item }) => item),
      ...readShopperDelivery(order.doc),
      ...(downloads.length > 0 ? { downloads } : null),
    });
  });
}

export async function handleGuestOrderRecovery(
  request: Request,
  options: GuestOrderRecoveryOptions,
): Promise<Response> {
  if (!enabled(options) || getMailAdapter() === noopMailAdapter) {
    return reply({ message: "Recovery is unavailable." }, 503);
  }
  const path = new URL(request.url).pathname;
  if (path === "/checkout/recovery/order" && request.method === "GET") {
    return readOrder(request, options);
  }
  if (request.method !== "POST" || request.headers.get("origin") !== options.origin) {
    return reply({ message: "Request denied." }, 403);
  }
  if (path === "/checkout/recovery/request") {
    return requestRecovery(request, options);
  }
  if (path === "/checkout/recovery/redeem") {
    return redeem(request, options);
  }
  return reply({ message: "Recovery route not found." }, 404);
}
