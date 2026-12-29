import { cmsLogger } from "@tanstack/cms-core";
import { z } from "zod";
import type { createStripeCheckoutClient } from "./payment-provider/stripe-provider.ts";
import type { StripeCheckoutNotice } from "./stripe-webhook.ts";

export type StripeCheckoutClient = ReturnType<typeof createStripeCheckoutClient>;

/** Capture evidence is validated at the provider boundary before use. */
export type StripeCaptureReader = {
  retrieveSession: (id: string) => Promise<object>;
  retrievePaymentIntent: (id: string) => Promise<object>;
};

const sessionEvidence = z.object({
  id: z.string(),
  mode: z.literal("payment"),
  status: z.enum(["open", "complete", "expired"]).nullable(),
  livemode: z.boolean(),
  amount_total: z.int().nonnegative(),
  currency: z.string().min(1),
  payment_status: z.enum(["paid", "unpaid", "no_payment_required"]),
  payment_intent: z.union([z.string(), z.object({ id: z.string() })]).nullable(),
  payment_method_types: z.array(z.string()).optional(),
  customer_details: z.object({ email: z.string().nullish() }).nullish(),
});
const intentEvidence = z.object({
  id: z.string(),
  livemode: z.boolean(),
  status: z.string(),
  amount_received: z.int().nonnegative(),
  currency: z.string().min(1),
  transfer_group: z.string().nullish(),
});

export async function verifyCheckoutCapture(
  stripe: StripeCaptureReader,
  notice: StripeCheckoutNotice,
  amount: number,
  currency: string,
  transferGroup?: string,
) {
  const { checkoutAttemptId, stripeAccountId, stripeEventId, stripeSessionId } = notice;
  function diagnostic(
    state: "pending" | "ignored",
    reason: string,
    observed?: { amount: number; currency: string },
  ) {
    cmsLogger().warn("[tancommerce] Stripe checkout requires reconciliation", {
      checkoutAttemptId,
      stripeAccountId,
      stripeEventId,
      stripeSessionId,
      stripePaymentIntentId: notice.stripePaymentIntentId || undefined,
      reason,
      expectedAmount: amount,
      expectedCurrency: currency,
      observedAmount: observed?.amount,
      observedCurrency: observed?.currency,
    });
    return {
      state,
      diagnostic: {
        diagnosticCode: state === "pending" ? "missing_evidence" : "payment_mismatch",
        observedAmount: observed?.amount ?? null,
        observedCurrency: observed?.currency ?? null,
      },
    };
  }

  try {
    const session = sessionEvidence.safeParse(await stripe.retrieveSession(stripeSessionId));
    if (!session.success) {
      return diagnostic("pending", "session_evidence_unavailable");
    }
    const data = session.data;
    if (transferGroup !== undefined && !data.payment_method_types) {
      return diagnostic("pending", "payment_methods_unavailable");
    }
    if (
      transferGroup !== undefined &&
      (data.payment_method_types?.length !== 1 || data.payment_method_types[0] !== "card")
    ) {
      return diagnostic("ignored", "payment_methods_mismatch");
    }
    if (
      data.id !== stripeSessionId ||
      data.livemode !== notice.livemode ||
      data.amount_total !== amount ||
      data.currency.toUpperCase() !== currency
    ) {
      return diagnostic("ignored", "session_mismatch", {
        amount: data.amount_total,
        currency: data.currency,
      });
    }
    if (notice.outcome !== "paid") {
      // A later paid event settles a Session whose failure or expiry is stale.
      if (data.payment_status === "paid") {
        return { state: "ignored" as const };
      }
      const terminalStatus = notice.outcome === "expired" ? "expired" : "complete";
      return data.payment_status === "unpaid" && data.status === terminalStatus
        ? { state: "verified" as const }
        : diagnostic("pending", "terminal_session_evidence_unavailable");
    }
    const intentId =
      typeof data.payment_intent === "string" ? data.payment_intent : data.payment_intent?.id;
    if (data.payment_status !== "paid" || !intentId) {
      return diagnostic("pending", "paid_session_or_intent_unavailable");
    }
    if (notice.stripePaymentIntentId && notice.stripePaymentIntentId !== intentId) {
      return diagnostic("ignored", "payment_intent_reference_mismatch");
    }
    const intent = intentEvidence.safeParse(await stripe.retrievePaymentIntent(intentId));
    if (!intent.success || intent.data.status !== "succeeded") {
      return diagnostic("pending", "capture_unavailable");
    }
    const capture = intent.data;
    if (transferGroup !== undefined && !capture.transfer_group) {
      return diagnostic("pending", "transfer_group_unavailable");
    }
    if (
      capture.id !== intentId ||
      capture.livemode !== notice.livemode ||
      capture.amount_received !== amount ||
      capture.currency.toUpperCase() !== currency ||
      (transferGroup !== undefined && capture.transfer_group !== transferGroup)
    ) {
      return diagnostic("ignored", "capture_mismatch", {
        amount: capture.amount_received,
        currency: capture.currency,
      });
    }
    return {
      state: "captured" as const,
      intentId,
      email: z.email().safeParse(data.customer_details?.email).data,
    };
  } catch {
    return diagnostic("pending", "provider_evidence_unavailable");
  }
}
