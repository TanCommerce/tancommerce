import { z } from "zod";
import type { readPaystackMarketplaceRouting } from "./marketplace-onboarding.ts";

/** Only the authenticated, non-bank fields needed for split reconciliation are retained. */
export const paystackSplitEvidenceSchema = z
  .strictObject({
    reference: z.string().regex(/^[a-zA-Z0-9.=-]{1,100}$/),
    paymentId: z.string().regex(/^[1-9][0-9]{0,19}$/),
    amount: z.int().positive(),
    currency: z.enum(["GHS", "NGN", "ZAR", "USD"]),
    integration: z.string().regex(/^[1-9][0-9]*$/),
    fee: z.int().nonnegative(),
    platformNet: z.int().nonnegative(),
    sellers: z
      .array(
        z.strictObject({
          subaccount: z.string().regex(/^ACCT_[a-zA-Z0-9]+$/),
          amount: z.int().positive(),
        }),
      )
      .min(2)
      .max(100),
    environment: z.enum(["test", "live"]).optional(),
  })
  .refine((evidence) => {
    if (
      !Number.isSafeInteger(Number(evidence.integration)) ||
      BigInt(evidence.paymentId) > 18_446_744_073_709_551_615n
    ) {
      return false;
    }
    let total = BigInt(evidence.fee) + BigInt(evidence.platformNet);
    let previous = "";
    for (const seller of evidence.sellers) {
      if (seller.subaccount <= previous) {
        return false;
      }
      previous = seller.subaccount;
      total += BigInt(seller.amount);
    }
    return total === BigInt(evidence.amount);
  });

export function matchesPaystackSplitEvidence(
  route: ReturnType<typeof readPaystackMarketplaceRouting>,
  value: unknown,
  reference: string,
  paymentId?: string,
) {
  const evidence = paystackSplitEvidenceSchema.safeParse(value);
  if (
    !evidence.success ||
    evidence.data.reference !== reference ||
    evidence.data.integration !== route.scope.account ||
    (evidence.data.environment && evidence.data.environment !== route.scope.environment) ||
    evidence.data.amount !== route.payableAmount ||
    evidence.data.currency !== route.currency ||
    BigInt(evidence.data.fee) + BigInt(evidence.data.platformNet) !==
      BigInt(route.platformAmount) ||
    evidence.data.sellers.length !== route.sellers.length ||
    (paymentId && evidence.data.paymentId !== paymentId)
  ) {
    return false;
  }
  const sellers = new Map(route.sellers.map((seller) => [seller.recipientId, seller.amount]));
  return evidence.data.sellers.every((seller) => sellers.get(seller.subaccount) === seller.amount);
}
