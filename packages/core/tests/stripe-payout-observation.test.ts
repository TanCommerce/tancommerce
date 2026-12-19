import { afterEach, expect, it, vi } from "vite-plus/test";
import { listStripeConnectedPayouts } from "../src/payment-provider/index.ts";

const input = {
  scope: { marketplace: "shop", account: "acct_platform", environment: "test" } as const,
  secretKey: "sk_test_fixture",
  recipientId: "acct_seller",
  limit: 2,
  startingAfter: "po_previous",
};

const payoutPage = {
  object: "list",
  has_more: true,
  data: [
    {
      id: "po_pending",
      object: "payout",
      amount: 4500,
      arrival_date: 1_800_000_000,
      created: 1_799_900_000,
      currency: "usd",
      livemode: false,
      status: "in_transit",
      method: "standard",
      type: "bank_account",
      destination: "ba_private_account",
      failure_message: "private provider details",
    },
    {
      id: "po_failed",
      object: "payout",
      amount: -200,
      arrival_date: null,
      created: 1_799_800_000,
      currency: "usd",
      livemode: false,
      status: "failed",
      method: "instant",
      type: "card",
      destination: "ba_another_private_account",
      failure_message: "another private provider detail",
    },
  ],
};

afterEach(() => vi.unstubAllGlobals());

it("reads connected-account payout state without exposing destination or raw failure details", async () => {
  const requests: Array<{
    method: string;
    path: string;
    query: string;
    stripeAccount: string | null;
  }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (value: string | Request | URL, init?: RequestInit) => {
      const request = new Request(value, init);
      const url = new URL(request.url);
      requests.push({
        method: request.method,
        path: url.pathname,
        query: url.searchParams.toString(),
        stripeAccount: request.headers.get("stripe-account"),
      });
      return Response.json(
        url.pathname === "/v1/account" ? { id: "acct_platform", object: "account" } : payoutPage,
      );
    }),
  );

  const result = await listStripeConnectedPayouts(input);

  expect(result).toEqual({
    status: "observed",
    hasMore: true,
    nextCursor: "po_failed",
    payouts: [
      {
        payoutId: "po_pending",
        amount: 4500,
        currency: "USD",
        status: "in_transit",
        method: "standard",
        type: "bank_account",
        createdAt: 1_799_900_000,
        arrivalAt: 1_800_000_000,
      },
      {
        payoutId: "po_failed",
        amount: -200,
        currency: "USD",
        status: "failed",
        method: "instant",
        type: "card",
        createdAt: 1_799_800_000,
        arrivalAt: null,
      },
    ],
    observedAt: expect.any(Number),
  });
  expect(JSON.stringify(result)).not.toContain("ba_private_account");
  expect(JSON.stringify(result)).not.toContain("private provider details");
  expect(requests).toEqual([
    { method: "GET", path: "/v1/account", query: "", stripeAccount: null },
    {
      method: "GET",
      path: "/v1/payouts",
      query: "limit=2&starting_after=po_previous",
      stripeAccount: "acct_seller",
    },
  ]);
});

it("returns an empty observed page separately from provider unavailability", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (value: string | Request | URL, init?: RequestInit) => {
      const url = new URL(new Request(value, init).url);
      return Response.json(
        url.pathname === "/v1/account"
          ? { id: "acct_platform", object: "account" }
          : { object: "list", has_more: false, data: [] },
      );
    }),
  );
  await expect(listStripeConnectedPayouts(input)).resolves.toMatchObject({
    status: "observed",
    hasMore: false,
    nextCursor: null,
    payouts: [],
  });

  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("secret provider response");
    }),
  );
  await expect(listStripeConnectedPayouts(input)).resolves.toEqual({ status: "unavailable" });
});

it("refuses unsafe scope, cursor, account, mode and malformed payout observations", async () => {
  for (const value of [
    { ...payoutPage, data: [payoutPage.data[1], payoutPage.data[1]] },
    {
      ...payoutPage,
      data: [{ ...payoutPage.data[0], livemode: true }, payoutPage.data[1]],
    },
    {
      ...payoutPage,
      data: [{ ...payoutPage.data[0], status: "unknown" }, payoutPage.data[1]],
    },
  ]) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | Request | URL, init?: RequestInit) => {
        const url = new URL(new Request(input, init).url);
        return Response.json(
          url.pathname === "/v1/account" ? { id: "acct_platform", object: "account" } : value,
        );
      }),
    );
    await expect(listStripeConnectedPayouts(input)).resolves.toEqual({ status: "unavailable" });
  }

  await expect(
    listStripeConnectedPayouts({ ...input, secretKey: "sk_live_fixture" }),
  ).resolves.toEqual({
    status: "unavailable",
  });
  await expect(
    listStripeConnectedPayouts({ ...input, recipientId: "acct_platform" }),
  ).resolves.toEqual({
    status: "unavailable",
  });
  await expect(listStripeConnectedPayouts({ ...input, limit: 101 })).resolves.toEqual({
    status: "unavailable",
  });
  await expect(
    listStripeConnectedPayouts({ ...input, startingAfter: "not-a-payout" }),
  ).resolves.toEqual({
    status: "unavailable",
  });
  await expect(
    listStripeConnectedPayouts({ ...input, scope: { ...input.scope, account: "acct_wrong" } }),
  ).resolves.toEqual({
    status: "unavailable",
  });
});
