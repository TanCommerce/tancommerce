import { createHash } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import {
  commitDocument,
  enqueueEvent,
  kickDispatch,
  systemContext,
} from "@tanstack/cms-core/server";
import { z } from "zod";
import { stripePayoutSchema as payoutSchema } from "./payment-provider/stripe-payout.ts";
import { getCheckoutStorage } from "./checkout-store.ts";
import { stripeConnectPayoutCollection } from "./collections/index.ts";
import { resolveStripePayoutSeller } from "./marketplace-onboarding.ts";
import { createStripeCheckoutClient } from "./payment-provider/stripe-provider.ts";

import { getMailAdapter, noopMailAdapter } from "./mail.ts";
import type { StripePayoutEmailOptions } from "./types.ts";

const accountId = z.string().regex(/^acct_[a-zA-Z0-9]+$/);
const eventSchema = z.object({
  type: z.enum([
    "payout.created",
    "payout.updated",
    "payout.paid",
    "payout.failed",
    "payout.canceled",
  ]),
  account: accountId,
  livemode: z.boolean(),
  data: z.object({ object: z.object({ object: z.literal("payout"), id: payoutSchema.shape.id }) }),
});
const storedSchema = payoutSchema.extend({
  marketplace: z.string(),
  subjectHash: z.hash("sha256"),
  platformAccount: accountId.optional(),
  connectedAccount: accountId.optional(),
});
const stages = { pending: 0, in_transit: 1, paid: 2, failed: 3, canceled: 3 };
const context = systemContext("reconcile verified Stripe Connect payouts");

export async function reconcileStripeConnectPayout(event: object): Promise<void> {
  const parsed = eventSchema.safeParse(event);
  if (!parsed.success) {
    return;
  }
  const { account, livemode, data } = parsed.data;
  const stripe = createStripeCheckoutClient();
  if (stripe.livemode !== livemode) {
    return;
  }
  const platform = accountId.parse(await stripe.accountId());
  if (account === platform) {
    return;
  }

  const environment = livemode ? "live" : "test";
  const storage = await getCheckoutStorage();
  const seller = await resolveStripePayoutSeller(storage, platform, environment, account);
  if (!seller) {
    return;
  }
  const payout = payoutSchema.parse(await stripe.retrieveConnectPayout(account, data.object.id));
  if (payout.id !== data.object.id || payout.livemode !== livemode) {
    throw new CmsError("Stripe Connect payout identity does not match.", "CONFLICT");
  }

  const key = createHash("sha256")
    .update(JSON.stringify([platform, environment, account, payout.id]))
    .digest("hex");
  const collection = stripeConnectPayoutCollection.name;
  const queued = await storage.transaction(async (tx) => {
    const owner = await resolveStripePayoutSeller(tx, platform, environment, account);
    if (!owner || JSON.stringify(owner) !== JSON.stringify(seller)) {
      return;
    }
    const id = `stripe-payout-${key}`;
    const existing = await tx.getDocument(collection, id);
    const previous = existing && storedSchema.parse(existing.doc.payout);
    if (
      previous &&
      (stages[previous.status] > stages[payout.status] ||
        (stages[previous.status] === 3 && previous.status !== payout.status))
    ) {
      return;
    }

    const record = {
      ...payout,
      marketplace: owner.scope.marketplace,
      subjectHash: owner.subjectHash,
      platformAccount: platform,
      connectedAccount: account,
    };
    if (previous && JSON.stringify(previous) === JSON.stringify(record)) {
      return;
    }
    if (
      existing &&
      (existing.doc.sellerId !== owner.sellerId ||
        previous?.subjectHash !== owner.subjectHash ||
        previous.marketplace !== owner.scope.marketplace)
    ) {
      throw new CmsError("Stripe Connect payout ownership does not match.", "CONFLICT");
    }
    await commitDocument(
      collection,
      id,
      { sellerId: owner.sellerId, payout: record, published: false },
      {
        ctx: context,
        expectedRevision: existing ? z.int().positive().parse(existing.doc._revision) : 0,
        expectedPendingVersion: 0,
      },
    );
    if (payout.status !== "paid" || previous?.status === "paid") {
      return false;
    }
    const eventId = await enqueueEvent(tx, {
      type: "tancommerce.stripe-connect-payout.paid",
      documentId: id,
      actor: "tancommerce-stripe-payout",
      occurredAt: new Date().toISOString(),
      payload: { payoutRecordId: id },
    });
    if (!eventId) {
      throw new Error("Stripe Connect payout outbox is unavailable.");
    }
    return true;
  });
  if (queued) {
    kickDispatch();
  }
}

const emailEventSchema = z.object({
  payoutRecordId: z.string().regex(/^stripe-payout-[a-f0-9]{64}$/),
});

export async function deliverStripePayoutEmail(
  payload: unknown,
  options: StripePayoutEmailOptions,
) {
  const { payoutRecordId } = emailEventSchema.parse(payload);
  const storage = await getCheckoutStorage();
  const message = await storage.transaction(async (transaction) => {
    const row = await transaction.getDocument(stripeConnectPayoutCollection.name, payoutRecordId);
    const payout = storedSchema.safeParse(row?.doc.payout).data;
    const sellerId = z.string().min(1).safeParse(row?.doc.sellerId).data;
    if (
      !row ||
      row.deletedAt ||
      row.doc.published !== false ||
      !sellerId ||
      payout?.status !== "paid" ||
      payout.marketplace !== options.marketplaceId ||
      !payout.platformAccount ||
      !payout.connectedAccount
    ) {
      return null;
    }
    const seller = await resolveStripePayoutSeller(
      transaction,
      payout.platformAccount,
      payout.livemode ? "live" : "test",
      payout.connectedAccount,
    );
    if (
      seller?.sellerId !== sellerId ||
      seller.scope.marketplace !== payout.marketplace ||
      seller.subjectHash !== payout.subjectHash
    ) {
      return null;
    }
    const recipient = await options.resolveRecipient({
      transaction,
      sellerId,
      scope: seller.scope,
    });
    if (
      !recipient ||
      createHash("sha256").update(recipient.sellerSubject).digest("hex") !== payout.subjectHash
    ) {
      return null;
    }
    return {
      to: z.email().max(254).parse(recipient.email),
      subject: "Your Stripe payout is on its way",
      text: "Stripe expects your payout to be available at its destination. Sign in to your seller account for the latest status and payout details.",
      idempotencyKey: `tancommerce-${payoutRecordId}`,
    };
  });
  if (!message) {
    return;
  }
  const adapter = getMailAdapter();
  if (adapter === noopMailAdapter) {
    throw new Error("Stripe Connect payout mail adapter is unavailable.");
  }
  try {
    await adapter.send(message);
  } catch {
    throw new Error("Stripe Connect payout email delivery failed.");
  }
}
