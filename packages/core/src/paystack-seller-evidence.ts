import { createHash } from "node:crypto";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { providerEventCollection } from "./collections/index.ts";
import { readPaystackMarketplaceRouting } from "./marketplace-onboarding.ts";
import { matchesPaystackSplitEvidence } from "./paystack-split-evidence.ts";
import { assertProviderAttemptIdentity, providerAttemptSchema } from "./provider-checkout-start.ts";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const paymentIdentity = z.object({
  provider: z.literal("paystack"),
  account: z.string(),
  environment: z.enum(["test", "live"]),
  paymentId: z.string(),
});
const eventIdentity = z.object({
  provider: z.literal("paystack"),
  marketplace: z.string(),
  account: z.string(),
  environment: z.enum(["test", "live"]),
  deliveryId: z.string().regex(/^[a-zA-Z0-9_.:-]{1,256}$/),
  eventType: z.literal("charge.success"),
  reference: z.string(),
  bodyDigest: z.hash("sha256"),
});

type Document = Parameters<typeof readPaystackMarketplaceRouting>[0];

/** Observes the original authenticated split, not a current balance or a payout. */
export async function readPaystackSellerSplitObservation(input: {
  transaction: StorageOps;
  checkoutId: string;
  sellerId: string;
  marketplaceId: string;
  amount: number;
  attempt: Document;
  order: Document;
}) {
  const attempt = providerAttemptSchema.safeParse(input.attempt.providerAttempt);
  if (!attempt.success || attempt.data.provider !== "paystack") {
    return undefined;
  }
  assertProviderAttemptIdentity(input.attempt, attempt.data);
  const identity = paymentIdentity.parse(input.order.providerPaymentIdentity);
  const scope = attempt.data.scope;
  const eventId = z
    .string()
    .regex(/^provider-event-[a-f0-9]{64}$/)
    .parse(input.order.marketplaceSettlementEventId);
  const event = await input.transaction.getDocument(providerEventCollection.name, eventId);
  if (!event || event.deletedAt) {
    throw new Error("Missing split event");
  }
  const details = eventIdentity.parse(event.doc);
  const route = readPaystackMarketplaceRouting(input.attempt, input.checkoutId, scope);
  if (
    scope.marketplace !== input.marketplaceId ||
    identity.account !== scope.account ||
    identity.environment !== scope.environment ||
    input.order.providerPaymentKey !==
      hash(JSON.stringify(["paystack", scope.account, scope.environment, identity.paymentId])) ||
    details.marketplace !== scope.marketplace ||
    details.account !== scope.account ||
    details.environment !== scope.environment ||
    details.reference !== attempt.data.reference ||
    eventId !==
      `provider-event-${hash(JSON.stringify(["paystack", scope.marketplace, scope.account, scope.environment, details.deliveryId]))}` ||
    !matchesPaystackSplitEvidence(
      route,
      event.doc.paystackSplitEvidence,
      attempt.data.reference,
      identity.paymentId,
    )
  ) {
    throw new Error("Inconsistent split evidence");
  }
  const seller = route.sellers.find((entry) => entry.sellerId === input.sellerId);
  if (input.amount === 0 && !seller) {
    return { status: "no_seller_share" as const };
  }
  if (!seller || seller.amount !== input.amount) {
    throw new Error("Inconsistent seller split");
  }
  return { status: "original_split_observed" as const, amount: seller.amount };
}
