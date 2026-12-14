import type { PaystackDisputeReader } from "./marketplace-disputes.ts";
import { z } from "zod";
import { getCheckoutStorage } from "./checkout-store.ts";
import { checkoutAttemptCollection } from "./collections/index.ts";
import { validatePaymentProviderScope } from "./payment-provider/registry.ts";
import type { PaymentProviderScope } from "./payment-provider/types.ts";
import { providerCheckoutIdentityKey } from "./provider-checkout-start.ts";
import { reconcileProviderCheckout } from "./provider-checkout-settlement.ts";
import { claimProviderEvent, finishProviderEvent } from "./provider-event-work.ts";

type Verify = Parameters<typeof reconcileProviderCheckout>[0]["verify"];
type Input = {
  eventId: string;
  providerId: string;
  scope: PaymentProviderScope;
  eventTypes: ReadonlyArray<string>;
  verify: Verify;
  retryAfterMs?: number;
  leaseMs?: number;
};

/** Internal scheduler hook; verifier and event mapping must come from trusted provider configuration. */
export async function processProviderPaymentEvent(input: Input) {
  const scope = validatePaymentProviderScope(input.scope);
  const providerId = z
    .string()
    .regex(/^[a-z][a-z0-9_-]{0,63}$/)
    .parse(input.providerId);
  const eventTypes = z.array(z.string().min(1).max(256)).min(1).max(32).parse(input.eventTypes);
  const retryAfterMs = z
    .int()
    .min(0)
    .max(86_400_000)
    .parse(input.retryAfterMs ?? 30_000);
  const verify = input.verify;
  const identity = { eventId: input.eventId, providerId, scope };
  const claim = await claimProviderEvent({ ...identity, leaseMs: input.leaseMs });
  if (claim.status !== "claimed") {
    return claim.status;
  }
  const token = claim.token;
  async function finish(outcome: "processed" | "retry" | "needs_review") {
    const completed =
      outcome === "retry"
        ? await finishProviderEvent({ ...identity, token, outcome, retryAfterMs })
        : await finishProviderEvent({ ...identity, token, outcome });
    return completed ? outcome : ("lease_lost" as const);
  }
  const event = claim.event;
  if (!event.reference || !eventTypes.includes(event.eventType)) {
    return finish("needs_review");
  }
  const storage = await getCheckoutStorage();
  const referenceKey = providerCheckoutIdentityKey(providerId, scope, event.reference, "reference");
  const matches = await storage.queryDocuments({
    collections: [checkoutAttemptCollection.name],
    includeDeleted: true,
    where: [{ field: "providerReferenceKey", value: referenceKey, scalar: true }],
    limit: 2,
  });
  if (matches.items.length > 1 || matches.items[0]?.deletedAt) {
    return finish("needs_review");
  }
  const checkout = matches.items[0];
  if (!checkout) {
    return finish("retry");
  }
  const result = await reconcileProviderCheckout({
    checkoutId: checkout.id,
    providerId,
    scope,
    verify,
    eventClaim: {
      ...identity,
      token,
      deliveryId: event.deliveryId,
      eventType: event.eventType,
      reference: event.reference,
      bodyDigest: event.bodyDigest,
      paystackSplitEvidence: event.paystackSplitEvidence,
    },
  });
  return finish(result === "paid" ? "processed" : "retry");
}

/** Route a recorded dispute to its own worker without consuming it as a payment event. */
export async function processProviderEvent(
  input: Input & {
    disputeReader?: PaystackDisputeReader;
  },
) {
  const storage = await getCheckoutStorage();
  const { providerEventCollection } = await import("./collections/index.ts");
  const { paystackDisputeTypes } = await import("./paystack-dispute-evidence.ts");
  const event = await storage.getDocument(providerEventCollection.name, input.eventId);
  if (
    input.providerId === "paystack" &&
    event &&
    !event.deletedAt &&
    typeof event.doc.eventType === "string" &&
    paystackDisputeTypes.some((type) => type === event.doc.eventType)
  ) {
    if (
      !input.disputeReader ||
      JSON.stringify(validatePaymentProviderScope(input.disputeReader.scope)) !==
        JSON.stringify(validatePaymentProviderScope(input.scope))
    ) {
      return "retry" as const;
    }
    const { processPaystackMarketplaceDisputeEvent } = await import("./marketplace-disputes.ts");
    return processPaystackMarketplaceDisputeEvent({
      eventId: input.eventId,
      reader: input.disputeReader,
      retryAfterMs: input.retryAfterMs,
      leaseMs: input.leaseMs,
    });
  }
  return processProviderPaymentEvent(input);
}
