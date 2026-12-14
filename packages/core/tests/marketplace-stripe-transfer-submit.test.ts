import { afterEach, expect, it, vi } from "vite-plus/test";
import { submitStripeTransferOnce } from "../src/payment-provider/stripe-transfer-submit.ts";

const claim = {
  scope: { marketplace: "shop", account: "acct_platform", environment: "test" } as const,
  secretKey: "sk_test_fixture",
  recipientId: "acct_seller",
  country: "US",
  currency: "USD",
  sourceChargeId: "ch_123",
  paymentIntentId: "pi_123",
  paymentAmount: 1000,
  movementId: `movement-${"a".repeat(64)}`,
  transferGroup: `order-${"b".repeat(64)}`,
  amount: 700,
};
const recipient = {
  id: "acct_seller",
  object: "v2.core.account",
  livemode: false,
  closed: false,
  applied_configurations: ["recipient"],
  identity: { country: "US" },
  defaults: { currency: "usd" },
  configuration: {
    recipient: {
      applied: true,
      capabilities: { stripe_balance: { stripe_transfers: { status: "active" } } },
    },
  },
};
const charge = {
  id: "ch_123",
  object: "charge",
  livemode: false,
  paid: true,
  captured: true,
  amount_captured: 1000,
  amount_refunded: 0,
  currency: "usd",
  payment_intent: "pi_123",
};
const transfer = {
  id: "tr_123",
  object: "transfer",
  livemode: false,
  amount: 700,
  amount_reversed: 0,
  reversed: false,
  currency: "usd",
  destination: "acct_seller",
  source_transaction: "ch_123",
  transfer_group: claim.transferGroup,
  metadata: { tancommerceMovementId: claim.movementId },
};

afterEach(() => vi.unstubAllGlobals());
function mockStripe(
  options: {
    account?: string;
    recipient?: unknown;
    charge?: unknown;
    transfer?: unknown;
    fail?: boolean;
    onRequest?: (url: URL) => void;
  } = {},
) {
  const calls: Array<{ url: URL; method: string; body: string; idempotency: string | null }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (value: string | Request | URL, init?: RequestInit) => {
      const url = new URL(
        typeof value === "string" ? value : "url" in value ? value.url : value.href,
      );
      const method = init?.method ?? "GET";
      options.onRequest?.(url);
      calls.push({
        url,
        method,
        body: typeof init?.body === "string" ? init.body : "",
        idempotency: new Headers(init?.headers).get("idempotency-key"),
      });
      if (url.pathname === "/v1/account") {
        return Response.json({ id: options.account ?? "acct_platform", object: "account" });
      }
      if (url.pathname.startsWith("/v2/core/accounts/")) {
        return Response.json(options.recipient ?? recipient);
      }
      if (url.pathname === "/v1/charges/ch_123") {
        return Response.json(options.charge ?? charge);
      }
      if (url.pathname === "/v1/transfers" && method === "POST") {
        if (options.fail) {
          throw new Error("sk_test_fixture");
        }
        return Response.json(options.transfer ?? transfer);
      }
      return new Response(null, { status: 404 });
    }),
  );
  return calls;
}

it("freezes the movement before awaiting provider responses", async () => {
  const mutable = { ...claim, scope: { ...claim.scope, account: String(claim.scope.account) } };
  const calls = mockStripe({
    onRequest: (url) => {
      if (url.pathname === "/v1/account") {
        mutable.recipientId = "acct_other";
        mutable.amount = 1;
        mutable.movementId = `movement-${"f".repeat(64)}`;
        mutable.scope.account = "acct_other";
      }
    },
  });
  expect(await submitStripeTransferOnce(mutable)).toEqual({
    status: "created",
    transferId: "tr_123",
  });
  const sent = calls.find((call) => call.method === "POST");
  expect(new URLSearchParams(sent?.body).get("destination")).toBe("acct_seller");
  expect(new URLSearchParams(sent?.body).get("amount")).toBe("700");
  expect(sent?.idempotency).toBe(claim.movementId);
});

it("sends one transfer tied to the saved movement and independently checked charge and recipient", async () => {
  const calls = mockStripe();
  expect(await submitStripeTransferOnce(claim)).toEqual({
    status: "created",
    transferId: "tr_123",
  });
  const requests = calls.filter((call) => call.method === "POST");
  expect(requests).toHaveLength(1);
  expect(requests[0]?.idempotency).toBe(claim.movementId);
  const body = new URLSearchParams(requests[0]?.body);
  expect(Object.fromEntries(body)).toMatchObject({
    amount: "700",
    currency: "usd",
    destination: "acct_seller",
    source_transaction: "ch_123",
    transfer_group: claim.transferGroup,
    "metadata[tancommerceMovementId]": claim.movementId,
  });
});

it("does not submit when capability, account, charge, amount or mode does not match", async () => {
  for (const options of [
    { account: "acct_other" },
    { recipient: { ...recipient, livemode: true } },
    { charge: { ...charge, amount_captured: 999 } },
    { charge: { ...charge, payment_intent: "pi_other" } },
    { charge: { ...charge, amount_refunded: 1 } },
    { charge: { ...charge, paid: false } },
  ]) {
    const calls = mockStripe(options);
    expect(await submitStripeTransferOnce(claim)).toEqual({ status: "not_started" });
    expect(calls.some((call) => call.method === "POST")).toBe(false);
  }
  const calls = mockStripe();
  expect(await submitStripeTransferOnce({ ...claim, amount: 0 })).toEqual({
    status: "not_started",
  });
  expect(calls).toHaveLength(0);
});

it("treats a lost response or mismatched response as unknown without retrying or leaking secrets", async () => {
  for (const options of [
    { fail: true },
    { transfer: { ...transfer, destination: "acct_other" } },
  ]) {
    const calls = mockStripe(options);
    expect(await submitStripeTransferOnce(claim)).toEqual({ status: "unknown" });
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
  }
});

it("encodes two seller movements separately against the same captured charge", async () => {
  const firstCalls = mockStripe();
  expect(await submitStripeTransferOnce(claim)).toMatchObject({ status: "created" });
  const second = {
    ...claim,
    recipientId: "acct_second",
    amount: 200,
    movementId: `movement-${"c".repeat(64)}`,
  };
  const secondCalls = mockStripe({
    recipient: { ...recipient, id: "acct_second" },
    transfer: {
      ...transfer,
      id: "tr_456",
      amount: 200,
      destination: "acct_second",
      metadata: { tancommerceMovementId: second.movementId },
    },
  });
  expect(await submitStripeTransferOnce(second)).toEqual({
    status: "created",
    transferId: "tr_456",
  });
  const first = firstCalls.find((call) => call.method === "POST");
  const next = secondCalls.find((call) => call.method === "POST");
  expect(first?.idempotency).not.toBe(next?.idempotency);
  expect(new URLSearchParams(next?.body).get("source_transaction")).toBe(claim.sourceChargeId);
  expect(new URLSearchParams(next?.body).get("destination")).toBe("acct_second");
});
