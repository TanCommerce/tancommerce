import type {
  HostedCheckoutAttemptOutcome,
  HostedCheckoutInput,
  HostedMarketplacePlan,
  CheckoutRequirements,
  ScopedPaymentProvider,
} from "./types.ts";
import { assertCheckoutRequirements, validatePaymentProviderScope } from "./registry.ts";

/**
 * Submit one provider operation. The caller must durably record the reference and intent before
 * calling this function; an unknown result must be reconciled before attempting another charge.
 */
export async function submitHostedCheckoutOnce(
  provider: ScopedPaymentProvider,
  input: HostedCheckoutInput,
  requirements: CheckoutRequirements,
  marketplace?: HostedMarketplacePlan,
): Promise<HostedCheckoutAttemptOutcome> {
  const reference = input.idempotencyKey;
  if (typeof reference !== "string" || !reference || reference !== reference.trim()) {
    return { state: "not_started", reason: "missing_reference" };
  }
  if (!Number.isSafeInteger(input.amount?.amount) || input.amount.amount <= 0) {
    return { state: "not_started", reason: "invalid_amount" };
  }
  if (provider.capabilities.hostedCheckout !== true || !provider.initHostedCheckout) {
    return { state: "not_started", reason: "unsupported" };
  }
  // A frozen provider split plan is required only when seller allocation happens at
  // payment time. Fulfillment-time providers (for example Flutterwave transfers) take
  // an ordinary hosted payment and pay sellers later through the durable payout flow.
  if (
    (requirements.marketplace?.timing === "payment" &&
      (!marketplace || !provider.initHostedMarketplaceCheckout)) ||
    (requirements.marketplace?.timing !== "payment" && marketplace)
  ) {
    return { state: "not_started", reason: "unsupported" };
  }
  let accepted: CheckoutRequirements;
  try {
    validatePaymentProviderScope(provider.scope);
    accepted = assertCheckoutRequirements(provider, requirements);
    if (accepted.style !== "hosted" || accepted.currency !== input.amount.currency) {
      return { state: "not_started", reason: "unsupported" };
    }
  } catch {
    return { state: "not_started", reason: "unsupported" };
  }
  const snapshot: HostedCheckoutInput = {
    ...input,
    amount: { ...input.amount },
    requirements: accepted,
  };
  if (input.lineItems) {
    snapshot.lineItems = input.lineItems.map((item) => ({ ...item }));
  }
  if (input.metadata) {
    snapshot.metadata = { ...input.metadata };
  }
  try {
    const checkout =
      marketplace && provider.initHostedMarketplaceCheckout
        ? await provider.initHostedMarketplaceCheckout(snapshot, structuredClone(marketplace))
        : await provider.initHostedCheckout(snapshot);
    const url = checkout.url ? URL.parse(checkout.url) : null;
    if (
      checkout.provider !== provider.id ||
      !url ||
      url.protocol !== "https:" ||
      url.username ||
      url.password
    ) {
      return { state: "unknown", reference };
    }
    return { state: "created", reference, checkout };
  } catch {
    return { state: "unknown", reference };
  }
}
