import Stripe from "stripe";
import { z } from "zod";
import { validatePaymentProviderScope } from "./registry.ts";
import type { PaymentProviderScope } from "./types.ts";

type StripeTransferInput = {
  scope: PaymentProviderScope;
  secretKey: string;
  transferId: string;
  recipientId: string;
  sourceChargeId: string;
  movementId: string;
  transferGroup: string;
  amount: number;
  currency: string;
};

function validate(input: StripeTransferInput): PaymentProviderScope | null {
  try {
    const scope = validatePaymentProviderScope(input.scope);
    const mode = /^(?:sk|rk)_(test|live)_[a-zA-Z0-9]+$/.exec(input.secretKey)?.[1];
    if (
      !mode ||
      mode !== scope.environment ||
      !/^acct_[a-zA-Z0-9]+$/.test(scope.account) ||
      !/^acct_[a-zA-Z0-9]+$/.test(input.recipientId) ||
      input.recipientId === scope.account ||
      !/^tr_[a-zA-Z0-9]+$/.test(input.transferId) ||
      !/^ch_[a-zA-Z0-9]+$/.test(input.sourceChargeId) ||
      !/^movement-[a-f0-9]{64}$/.test(input.movementId) ||
      !/^order-[a-f0-9]{64}$/.test(input.transferGroup) ||
      !Number.isSafeInteger(input.amount) ||
      input.amount <= 0 ||
      !/^[A-Z]{3}$/.test(input.currency)
    ) {
      return null;
    }
    return scope;
  } catch {
    return null;
  }
}

/** Read-only observation of a known transfer; this does not establish payout or account ownership. */
export async function inspectStripeTransfer(value: StripeTransferInput): Promise<
  | { status: "unavailable" }
  | {
      status: "observed";
      transferId: string;
      amount: number;
      currency: string;
      amountReversed: number;
    }
> {
  const input = { ...value, scope: { ...value.scope } };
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
    const transfer = await stripe.transfers.retrieve(input.transferId);
    if (
      transfer.object !== "transfer" ||
      transfer.id !== input.transferId ||
      transfer.livemode !== (scope.environment === "live") ||
      transfer.destination !== input.recipientId ||
      transfer.source_transaction !== input.sourceChargeId ||
      transfer.amount !== input.amount ||
      transfer.currency !== input.currency.toLowerCase() ||
      transfer.transfer_group !== input.transferGroup ||
      transfer.metadata?.tancommerceMovementId !== input.movementId ||
      !Number.isSafeInteger(transfer.amount_reversed) ||
      transfer.amount_reversed < 0 ||
      transfer.amount_reversed > input.amount ||
      transfer.reversed !== (transfer.amount_reversed === input.amount)
    ) {
      return { status: "unavailable" };
    }
    return {
      status: "observed",
      transferId: input.transferId,
      amount: input.amount,
      currency: input.currency,
      amountReversed: transfer.amount_reversed,
    };
  } catch {
    return { status: "unavailable" };
  }
}

/** Find a known movement after a lost response. Absence never proves a transfer was not sent. */
export async function findStripeTransfer(value: Omit<StripeTransferInput, "transferId">) {
  const input = { ...value, scope: { ...value.scope } };
  const scope = validate({ ...input, transferId: "tr_probe" });
  if (!scope) {
    return { status: "unavailable" as const };
  }
  const stripe = new Stripe(input.secretKey, {
    httpClient: Stripe.createFetchHttpClient(),
    maxNetworkRetries: 0,
    timeout: 10_000,
  });
  try {
    const platform = await stripe.accounts.retrieveCurrent();
    if (platform.object !== "account" || platform.id !== scope.account) {
      return { status: "unavailable" as const };
    }
    const pageSchema = z.object({
      object: z.literal("list"),
      has_more: z.boolean(),
      data: z
        .array(
          z.object({
            id: z.string().regex(/^tr_[a-zA-Z0-9]+$/),
            object: z.literal("transfer"),
            transfer_group: z.string(),
            metadata: z.record(z.string(), z.string()),
          }),
        )
        .max(100),
    });
    const seen = new Set<string>();
    let cursor: string | undefined;
    let match: string | undefined;
    for (let pageNumber = 0; pageNumber < 10; pageNumber++) {
      const params: Stripe.TransferListParams = {
        transfer_group: input.transferGroup,
        limit: 100,
      };
      if (cursor) {
        params.starting_after = cursor;
      }
      const raw = await stripe.transfers.list(params);
      const page = pageSchema.safeParse(raw);
      if (!page.success) {
        return { status: "unavailable" as const };
      }
      for (const item of page.data.data) {
        if (seen.has(item.id) || item.transfer_group !== input.transferGroup) {
          return { status: "unavailable" as const };
        }
        seen.add(item.id);
        if (item.metadata.tancommerceMovementId === input.movementId) {
          if (match) {
            return { status: "unavailable" as const };
          }
          match = item.id;
        }
      }
      if (!page.data.has_more) {
        return match
          ? await inspectStripeTransfer({ ...input, transferId: match })
          : { status: "unavailable" as const };
      }
      cursor = page.data.data.at(-1)?.id;
      if (!cursor) {
        return { status: "unavailable" as const };
      }
    }
    return { status: "unavailable" as const };
  } catch {
    return { status: "unavailable" as const };
  }
}
