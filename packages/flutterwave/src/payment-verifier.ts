import type { PaymentProviderScope } from "tancommerce/payment-provider";
import { createFlutterwaveChargeClient } from "./charges.ts";
import type { FlutterwaveTokenSourceOptions } from "./oauth.ts";

export type FlutterwavePaymentVerifierOptions = FlutterwaveTokenSourceOptions & {
  /** Currencies independently verified for this account and environment. */
  verifiedCurrencies: ReadonlyArray<string>;
  /** Validate the credential-to-account and environment binding from trusted server evidence. */
  assertAccount: (scope: Readonly<PaymentProviderScope>) => boolean | Promise<boolean>;
  /** Prove the charge belongs to this account and persisted payment attempt, not just a reference supplied by a shopper. */
  assertPaymentOwnership: (input: {
    scope: Readonly<PaymentProviderScope>;
    reference: string;
    chargeId: string;
  }) => boolean | Promise<boolean>;
};

const supported = new Set(["NGN", "GHS", "KES", "ZAR", "USD", "EUR", "GBP"]);

/** Server-only verifier for a previously persisted attempt. Does not enable checkout or marketplace splits. */
export function createFlutterwavePaymentVerifier(options: FlutterwavePaymentVerifierOptions) {
  const scope = Object.freeze({ ...options.scope });
  const currencies = [...options.verifiedCurrencies];
  if (
    typeof options.assertAccount !== "function" ||
    typeof options.assertPaymentOwnership !== "function" ||
    currencies.length < 1 ||
    currencies.length > supported.size ||
    new Set(currencies).size !== currencies.length ||
    currencies.some((currency) => !supported.has(currency))
  ) {
    throw new Error("Flutterwave payment verifier is not configured");
  }
  const assertAccount = options.assertAccount;
  const assertPaymentOwnership = options.assertPaymentOwnership;
  const client = createFlutterwaveChargeClient({ ...options, scope });
  return async (value: { reference: string; amount: { amount: number; currency: string } }) => {
    const input = { reference: value.reference, amount: { ...value.amount } };
    if (!currencies.includes(input.amount.currency)) {
      return { status: "unresolved" as const };
    }
    try {
      if ((await assertAccount(scope)) !== true) {
        return { status: "unresolved" as const };
      }
      const observation = await client.findByReference(input);
      if (
        observation.status !== "observed" ||
        observation.providerStatus !== "succeeded" ||
        observation.refunded ||
        (await assertPaymentOwnership({
          scope,
          reference: input.reference,
          chargeId: observation.chargeId,
        })) !== true ||
        (await assertAccount(scope)) !== true
      ) {
        return { status: "unresolved" as const };
      }
      return {
        status: "verified_paid" as const,
        reference: input.reference,
        paymentId: observation.chargeId,
        amount: input.amount,
      };
    } catch {
      return { status: "unresolved" as const };
    }
  };
}
