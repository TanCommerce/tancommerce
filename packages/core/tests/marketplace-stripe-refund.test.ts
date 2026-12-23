import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  inspectStripeRefund,
  submitStripeRefundOnce,
} from "../src/payment-provider/stripe-refund.ts";

const input = {
  scope: { marketplace: "shop", account: "acct_platform", environment: "test" } as const,
  secretKey: "sk_test_fixture",
  chargeId: "ch_123",
  paymentIntentId: "pi_123",
  paymentAmount: 1000,
  amount: 300,
  currency: "USD",
  requestKey: `refund-${"a".repeat(64)}`,
};
const charge = {
  id: "ch_123",
  object: "charge",
  livemode: false,
  paid: true,
  captured: true,
  amount_captured: 1000,
  amount_refunded: 100,
  currency: "usd",
  payment_intent: "pi_123",
  transfer_data: null,
};
const refund = {
  id: "re_123",
  object: "refund",
  charge: "ch_123",
  payment_intent: "pi_123",
  livemode: false,
  created: 1_797_360_000,
  amount: 300,
  currency: "usd",
  status: "pending",
  metadata: { tancommerceRefundRequest: input.requestKey },
};
afterEach(() => vi.unstubAllGlobals());
function mockStripe(
  options: {
    account?: string;
    charge?: unknown;
    refund?: unknown;
    pages?: Array<unknown>;
    fail?: boolean;
    onRequest?: () => void;
  } = {},
) {
  const calls: Array<{ url: URL; method: string; body: string; key: string | null }> = [];
  let page = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (value: string | Request | URL, init?: RequestInit) => {
      const url = new URL(
        typeof value === "string" ? value : "url" in value ? value.url : value.href,
      );
      const method = init?.method ?? "GET";
      calls.push({
        url,
        method,
        body: typeof init?.body === "string" ? init.body : "",
        key: new Headers(init?.headers).get("idempotency-key"),
      });
      options.onRequest?.();
      if (url.pathname === "/v1/account") {
        return Response.json({ id: options.account ?? "acct_platform", object: "account" });
      }
      if (url.pathname === "/v1/charges/ch_123") {
        return Response.json(options.charge ?? charge);
      }
      if (url.pathname === "/v1/refunds" && method === "POST") {
        if (options.fail) {
          throw new Error("sk_test_fixture");
        }
        return Response.json(options.refund ?? refund);
      }
      if (url.pathname === "/v1/refunds" && method === "GET") {
        return Response.json(
          options.pages?.[page++] ?? {
            object: "list",
            data: [refund],
            has_more: false,
            url: "/v1/refunds",
          },
        );
      }
      return new Response(null, { status: 404 });
    }),
  );
  return calls;
}
it("submits an exact partial refund once for the verified platform charge", async () => {
  const calls = mockStripe();
  expect(await submitStripeRefundOnce(input)).toEqual({
    status: "observed",
    refundId: "re_123",
    providerStatus: "pending",
    providerCreatedAt: 1_797_360_000_000,
  });
  const posts = calls.filter((call) => call.method === "POST");
  expect(posts).toHaveLength(1);
  expect(posts[0]?.key).toBe(input.requestKey);
  expect(Object.fromEntries(new URLSearchParams(posts[0]?.body))).toMatchObject({
    charge: "ch_123",
    amount: "300",
    "metadata[tancommerceRefundRequest]": input.requestKey,
  });
});
it("does not submit for a mismatched account, payment, charge type or refundable balance", async () => {
  for (const options of [
    { account: "acct_other" },
    { charge: { ...charge, payment_intent: "pi_other" } },
    { charge: { ...charge, livemode: true } },
    { charge: { ...charge, amount_refunded: 800 } },
    { charge: { ...charge, transfer_data: { destination: "acct_seller" } } },
  ]) {
    const calls = mockStripe(options);
    expect(await submitStripeRefundOnce(input)).toEqual({ status: "not_started" });
    expect(calls.some((call) => call.method === "POST")).toBe(false);
  }
});
it("does not retry an uncertain submission or trust a mismatched response", async () => {
  for (const options of [
    { fail: true },
    { refund: { ...refund, amount: 301 } },
    { refund: { ...refund, metadata: {} } },
    { refund: { ...refund, created: undefined } },
    { refund: { ...refund, created: Number.MAX_SAFE_INTEGER } },
  ]) {
    const calls = mockStripe(options);
    expect(await submitStripeRefundOnce(input)).toEqual({ status: "unknown" });
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
  }
});
it("reconciles by paging every refund on the original charge, without inferring absence", async () => {
  const unrelated = {
    ...refund,
    id: "re_other",
    metadata: { tancommerceRefundRequest: "other-request" },
  };
  const calls = mockStripe({
    pages: [
      { object: "list", data: [unrelated], has_more: true },
      { object: "list", data: [{ ...refund, status: "succeeded" }], has_more: false },
    ],
  });
  expect(await inspectStripeRefund(input)).toEqual({
    status: "observed",
    refundId: "re_123",
    providerStatus: "succeeded",
    providerCreatedAt: 1_797_360_000_000,
  });
  const list = calls.filter((call) => call.url.pathname === "/v1/refunds");
  expect(list).toHaveLength(2);
  expect(list[1]?.url.searchParams.get("starting_after")).toBe("re_other");
});
it("rejects absent, duplicate and inconsistent observations", async () => {
  for (const data of [
    [],
    [refund, refund],
    [{ ...refund, charge: "ch_other" }],
    [{ ...refund, status: "unexpected" }],
  ]) {
    mockStripe({ pages: [{ object: "list", data, has_more: false }] });
    expect(await inspectStripeRefund(input)).toEqual({ status: "unresolved" });
  }
});

it("does not accept a result when another page is inconsistent or pagination repeats", async () => {
  const unrelated = { ...refund, id: "re_other", metadata: {} };
  for (const pages of [
    [
      { object: "list", data: [refund], has_more: true },
      { object: "list", data: [refund], has_more: false },
    ],
    [
      { object: "list", data: [refund, unrelated], has_more: true },
      { object: "list", data: [unrelated], has_more: true },
    ],
    [
      { object: "list", data: [refund], has_more: true },
      { object: "list", data: [], has_more: true },
    ],
  ]) {
    mockStripe({ pages });
    expect(await inspectStripeRefund(input)).toEqual({ status: "unresolved" });
  }
});
it("freezes payment identity before provider calls", async () => {
  const mutable = { ...input, scope: { ...input.scope, account: String(input.scope.account) } };
  const calls = mockStripe({
    onRequest: () => {
      mutable.amount = 1;
      mutable.chargeId = "ch_other";
      mutable.scope.account = "acct_other";
    },
  });
  expect((await submitStripeRefundOnce(mutable)).status).toBe("observed");
  expect(
    new URLSearchParams(calls.find((call) => call.method === "POST")?.body).get("amount"),
  ).toBe("300");
});
