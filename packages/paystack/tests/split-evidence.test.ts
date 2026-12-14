import { createHmac } from "node:crypto";
import { expect, it } from "vite-plus/test";
import { createPaystackPaymentProvider, verifyPaystackSplitEvent } from "../src/index.ts";

const scope = { marketplace: "shop", account: "463433", environment: "test" } as const;
const expected = {
  reference: "ref-123",
  amount: 10_000,
  currency: "NGN",
  platformAmount: 3000,
  sellers: [
    { subaccount: "ACCT_a", amount: 4000 },
    { subaccount: "ACCT_b", amount: 3000 },
  ],
};
const event = {
  event: "charge.success",
  data: {
    id: 123,
    reference: "ref-123",
    status: "success",
    amount: 10_000,
    currency: "NGN",
    split: {
      formula: {
        type: "flat",
        bearer_type: "account",
        integration: 463_433,
        subaccounts: [
          { subaccount_code: "ACCT_a", share: 4000 },
          { subaccount_code: "ACCT_b", share: 3000 },
        ],
      },
      shares: {
        paystack: 100,
        integration: 2900,
        subaccounts: [
          { subaccount_code: "ACCT_a", amount: 4000 },
          { subaccount_code: "ACCT_b", amount: 3000 },
        ],
      },
    },
  },
};
function signed(payload: unknown) {
  const rawBody = JSON.stringify(payload);
  const signatureHeader = createHmac("sha512", "sk_test_secret").update(rawBody).digest("hex");
  return {
    rawBody,
    signatureHeader,
    secret: "sk_test_secret",
    headers: new Headers({ "x-paystack-signature": signatureHeader }),
  };
}

it("validates signed split formula and actual shares without exposing raw account data", async () => {
  const result = await verifyPaystackSplitEvent({
    scope,
    expected,
    webhook: { scheme: "legacy" },
    input: signed(event),
  });
  expect(result).toEqual({ status: "matched", paymentId: "123", fee: 100, platformNet: 2900 });
  expect(JSON.stringify(result)).not.toContain("ACCT_");
  expect(
    await verifyPaystackSplitEvent({
      scope,
      expected,
      webhook: { scheme: "legacy" },
      input: { ...signed(event), rawBody: JSON.stringify(event) + " " },
    }),
  ).toEqual({ status: "unavailable" });
});

it("projects signed split evidence without retaining customer or bank details", async () => {
  const payload = structuredClone(event);
  Object.assign(payload.data, {
    customer: { email: "private@example.test" },
    bank_account: "0123456789",
  });
  const verified = await createPaystackPaymentProvider(scope, { scheme: "legacy" }).verifyWebhook(
    signed(payload),
  );
  expect(verified?.paystackSplitEvidence).toEqual({
    reference: "ref-123",
    paymentId: "123",
    amount: 10_000,
    currency: "NGN",
    integration: "463433",
    fee: 100,
    platformNet: 2900,
    sellers: [
      { subaccount: "ACCT_a", amount: 4000 },
      { subaccount: "ACCT_b", amount: 3000 },
    ],
  });
  expect(JSON.stringify(verified?.paystackSplitEvidence)).not.toContain("private@example.test");
  expect(JSON.stringify(verified?.paystackSplitEvidence)).not.toContain("0123456789");
});

it("rejects a signed event with wrong seller shares, account, currency or fee allocation", async () => {
  const changes = [
    { ...event, data: { ...event.data, amount: 9999 } },
    { ...event, data: { ...event.data, currency: "USD" } },
    {
      ...event,
      data: {
        ...event.data,
        split: { ...event.data.split, formula: { ...event.data.split.formula, integration: 1 } },
      },
    },
    {
      ...event,
      data: {
        ...event.data,
        split: {
          ...event.data.split,
          formula: { ...event.data.split.formula, bearer_type: "all" },
        },
      },
    },
    {
      ...event,
      data: {
        ...event.data,
        split: { ...event.data.split, shares: { ...event.data.split.shares, integration: 3000 } },
      },
    },
    {
      ...event,
      data: {
        ...event.data,
        split: {
          ...event.data.split,
          shares: {
            ...event.data.split.shares,
            subaccounts: [
              { subaccount_code: "ACCT_a", amount: 4000 },
              { subaccount_code: "ACCT_a", amount: 3000 },
            ],
          },
        },
      },
    },
  ];
  for (const payload of changes) {
    expect(
      await verifyPaystackSplitEvent({
        scope,
        expected,
        webhook: { scheme: "legacy" },
        input: signed(payload),
      }),
    ).toEqual({ status: "unavailable" });
  }
});

it("accepts the current signing scheme and rejects scope and timestamp mismatches", async () => {
  const rawBody = JSON.stringify(event);
  const timestamp = Math.floor(Date.now() / 1000);
  const digest = createHmac("sha512", "whsec_secret")
    .update(`${timestamp}.${rawBody}`)
    .digest("hex");
  const input = {
    rawBody,
    signatureHeader: `t=${timestamp},v1=whk_fixture:${digest}`,
    secret: "whsec_secret",
  };
  expect(
    await verifyPaystackSplitEvent({ scope, expected, webhook: { scheme: "current" }, input }),
  ).toMatchObject({ status: "matched" });
  expect(
    await verifyPaystackSplitEvent({
      scope: { ...scope, account: "999" },
      expected,
      webhook: { scheme: "current" },
      input,
    }),
  ).toEqual({ status: "unavailable" });
  expect(
    await verifyPaystackSplitEvent({
      scope,
      expected,
      webhook: { scheme: "current" },
      input: { ...input, signatureHeader: `t=${timestamp - 301},v1=whk_fixture:${digest}` },
    }),
  ).toEqual({ status: "unavailable" });
});
