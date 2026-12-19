import Stripe from "stripe";
import { z } from "zod";
import { validatePaymentProviderScope } from "./registry.ts";
import type { PaymentProviderScope } from "./types.ts";

type StripeConnectedPayoutInput = {
  scope: PaymentProviderScope;
  secretKey: string;
  recipientId: string;
  limit: number;
  startingAfter?: string;
};

function validate(input: StripeConnectedPayoutInput): PaymentProviderScope | null {
  try {
    const scope = validatePaymentProviderScope(input.scope);
    const mode = /^(?:sk|rk)_(test|live)_[a-zA-Z0-9]+$/.exec(input.secretKey)?.[1];
    if (
      !mode ||
      mode !== scope.environment ||
      !/^acct_[a-zA-Z0-9]+$/.test(scope.account) ||
      !/^acct_[a-zA-Z0-9]+$/.test(input.recipientId) ||
      input.recipientId === scope.account ||
      !Number.isSafeInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > 100 ||
      (input.startingAfter !== undefined && !/^po_[a-zA-Z0-9]+$/.test(input.startingAfter))
    ) {
      return null;
    }
    return scope;
  } catch {
    return null;
  }
}

const payoutPageSchema = z.object({
  object: z.literal("list"),
  has_more: z.boolean(),
  data: z
    .array(
      z.object({
        id: z.string().regex(/^po_[a-zA-Z0-9]+$/),
        object: z.literal("payout"),
        amount: z.number().int().safe(),
        arrival_date: z.number().int().positive().nullable(),
        created: z.number().int().positive(),
        currency: z.string().regex(/^[a-z]{3}$/),
        livemode: z.boolean(),
        status: z.enum(["pending", "in_transit", "paid", "failed", "canceled"]),
        method: z.enum(["standard", "instant"]),
        type: z.enum(["bank_account", "card", "fpx"]),
      }),
    )
    .max(100),
});

/** Read a seller's connected-account payout status without treating it as transfer or payment proof. */
export async function listStripeConnectedPayouts(inputValue: StripeConnectedPayoutInput): Promise<
  | { status: "unavailable" }
  | {
      status: "observed";
      payouts: Array<{
        payoutId: string;
        amount: number;
        currency: string;
        status: "pending" | "in_transit" | "paid" | "failed" | "canceled";
        method: "standard" | "instant";
        type: "bank_account" | "card" | "fpx";
        createdAt: number;
        arrivalAt: number | null;
      }>;
      hasMore: boolean;
      nextCursor: string | null;
      observedAt: number;
    }
> {
  const input = { ...inputValue, scope: { ...inputValue.scope } };
  const scope = validate(input);
  if (!scope) {
    return { status: "unavailable" };
  }
  const stripe = new Stripe(input.secretKey, {
    httpClient: Stripe.createFetchHttpClient(),
    maxNetworkRetries: 0,
    timeout: 10_000,
  });
  try {
    const platform = await stripe.accounts.retrieveCurrent();
    if (platform.object !== "account" || platform.id !== scope.account) {
      return { status: "unavailable" };
    }
    const params: Stripe.PayoutListParams = { limit: input.limit };
    if (input.startingAfter) {
      params.starting_after = input.startingAfter;
    }
    const raw = await stripe.payouts.list(params, { stripeAccount: input.recipientId });
    const page = payoutPageSchema.safeParse(raw);
    if (
      !page.success ||
      page.data.data.length > input.limit ||
      new Set(page.data.data.map((payout) => payout.id)).size !== page.data.data.length ||
      page.data.data.some((payout) => payout.livemode !== (scope.environment === "live"))
    ) {
      return { status: "unavailable" };
    }
    const last = page.data.data.at(-1)?.id;
    if (page.data.has_more && !last) {
      return { status: "unavailable" };
    }
    return {
      status: "observed",
      payouts: page.data.data.map((payout) => ({
        payoutId: payout.id,
        amount: payout.amount,
        currency: payout.currency.toUpperCase(),
        status: payout.status,
        method: payout.method,
        type: payout.type,
        createdAt: payout.created,
        arrivalAt: payout.arrival_date,
      })),
      hasMore: page.data.has_more,
      nextCursor: page.data.has_more ? last! : null,
      observedAt: Date.now(),
    };
  } catch {
    return { status: "unavailable" };
  }
}
