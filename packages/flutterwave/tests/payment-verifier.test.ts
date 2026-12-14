import { expect, it, vi } from "vite-plus/test";
import { createFlutterwavePaymentVerifier } from "../src/index.ts";
import type { PaymentProviderScope } from "tancommerce/payment-provider";

const scope = { marketplace: "shop", account: "merchant", environment: "test" } as const;
const input = { reference: "flw-1234567890", amount: { amount: 29, currency: "NGN" } };
const charge = {
  id: "chg_123",
  reference: input.reference,
  amount: 0.29,
  currency: "NGN",
  status: "succeeded",
  refunded: false,
};
function setup(changed: Partial<typeof charge> = {}) {
  const fetcher = vi.fn<typeof fetch>(async (value) => {
    const url = new URL(String(value));
    if (url.hostname === "idp.flutterwave.com") {
      return Response.json({ access_token: "token", token_type: "Bearer", expires_in: 600 });
    }
    if (url.pathname === "/charges") {
      return Response.json({
        status: "success",
        data: [{ ...charge, ...changed }],
        meta: { page_info: { total: 1, current_page: 1, total_pages: 1 } },
      });
    }
    return Response.json({ status: "success", data: { ...charge, ...changed } });
  });
  const assertAccount = vi.fn(async (_scope: Readonly<PaymentProviderScope>) => true);
  const assertPaymentOwnership = vi.fn(
    async (_value: {
      scope: Readonly<PaymentProviderScope>;
      reference: string;
      chargeId: string;
    }) => true,
  );
  const verify = createFlutterwavePaymentVerifier({
    scope,
    clientId: "id",
    clientSecret: "secret",
    fetch: fetcher,
    verifiedCurrencies: ["NGN"],
    assertAccount,
    assertPaymentOwnership,
  });
  return { verify, assertAccount, assertPaymentOwnership, fetcher };
}

it("requires account binding, exact list and readback, and payment ownership before returning verified money", async () => {
  const { verify, assertAccount, assertPaymentOwnership, fetcher } = setup();
  expect(await verify(input)).toEqual({
    status: "verified_paid",
    reference: input.reference,
    paymentId: "chg_123",
    amount: input.amount,
  });
  expect(assertAccount).toHaveBeenCalledTimes(2);
  expect(assertPaymentOwnership).toHaveBeenCalledWith({
    scope,
    reference: input.reference,
    chargeId: "chg_123",
  });
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it("fails closed for unsupported currencies, non-success states, refunds, or missing trusted ownership", async () => {
  for (const changed of [
    { status: "pending" },
    { status: "failed" },
    { refunded: true },
    { amount: 0.3 },
  ]) {
    expect(await setup(changed).verify(input)).toEqual({ status: "unresolved" });
  }
  const denied = setup();
  denied.assertPaymentOwnership.mockResolvedValue(false);
  expect(await denied.verify(input)).toEqual({ status: "unresolved" });
  const noAccount = setup();
  noAccount.assertAccount.mockResolvedValue(false);
  expect(await noAccount.verify(input)).toEqual({ status: "unresolved" });
  expect(noAccount.fetcher).not.toHaveBeenCalled();
  const changedAccount = setup();
  changedAccount.assertAccount.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  expect(await changedAccount.verify(input)).toEqual({ status: "unresolved" });
  const currency = setup();
  expect(await currency.verify({ ...input, amount: { ...input.amount, currency: "USD" } })).toEqual(
    { status: "unresolved" },
  );
  expect(currency.fetcher).not.toHaveBeenCalled();
});

it("freezes expected money while trusted callbacks run and redacts callback failures", async () => {
  const mutable = structuredClone(input);
  const { verify, assertAccount } = setup();
  assertAccount.mockImplementation(async () => {
    mutable.amount.amount = 1;
    mutable.reference = "other-123";
    return true;
  });
  expect(await verify(mutable)).toMatchObject({
    status: "verified_paid",
    reference: input.reference,
    amount: input.amount,
  });
  const failed = setup();
  failed.assertPaymentOwnership.mockRejectedValue(new Error("private-credential"));
  expect(await failed.verify(input)).toEqual({ status: "unresolved" });
});
