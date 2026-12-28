import { createHash } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import { stripePayoutSchema as payoutSchema } from "./payment-provider/stripe-payout.ts";
import { getCheckoutStorage } from "./checkout-store.ts";
import { stripeConnectPayoutCollection } from "./collections/index.ts";
import { resolveStripePayoutSeller } from "./marketplace-onboarding.ts";
import { createStripeCheckoutClient } from "./payment-provider/stripe-provider.ts";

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
  await storage.transaction(async (tx) => {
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
  });
}
