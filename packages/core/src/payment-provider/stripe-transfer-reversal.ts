import Stripe from "stripe";
import { inspectStripeTransfer } from "./stripe-transfer.ts";

type TransferInput = Parameters<typeof inspectStripeTransfer>[0];

/** Read-only verification of a specific reversal on an independently verified transfer. */
export async function inspectStripeTransferReversal(
  value: TransferInput & {
    reversalId: string;
    expectedAmount: number;
  },
) {
  const input = { ...value, scope: { ...value.scope } };
  if (
    !/^trr_[a-zA-Z0-9]+$/.test(input.reversalId) ||
    !Number.isSafeInteger(input.expectedAmount) ||
    input.expectedAmount <= 0 ||
    input.expectedAmount > input.amount
  ) {
    return { status: "unavailable" as const };
  }
  const transfer = await inspectStripeTransfer(input);
  if (transfer.status !== "observed" || transfer.amountReversed < input.expectedAmount) {
    return { status: "unavailable" as const };
  }
  const stripe = new Stripe(input.secretKey, {
    httpClient: Stripe.createFetchHttpClient(),
    maxNetworkRetries: 0,
    timeout: 10_000,
  });
  try {
    const reversal = await stripe.transfers.retrieveReversal(input.transferId, input.reversalId);
    if (
      reversal.object !== "transfer_reversal" ||
      reversal.id !== input.reversalId ||
      reversal.transfer !== input.transferId ||
      reversal.amount !== input.expectedAmount ||
      reversal.currency !== input.currency.toLowerCase()
    ) {
      return { status: "unavailable" as const };
    }
    return { status: "observed" as const, reversalId: reversal.id, amount: reversal.amount };
  } catch {
    return { status: "unavailable" as const };
  }
}
