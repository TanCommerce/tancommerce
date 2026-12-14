import { expect, it, vi } from "vite-plus/test";
import { createPaystackHostedClient } from "../src/index.ts";

const scope = { marketplace: "shop", account: "463433", environment: "test" } as const;
const checkout = {
  orderDraftId: "order1",
  customerEmail: "buyer@example.com",
  amount: { amount: 10_000, currency: "NGN" },
  successUrl: "https://shop.example/return",
  cancelUrl: "https://shop.example/cancel",
  idempotencyKey: "ref.123",
};
const allocation = {
  currency: "NGN",
  payableAmount: 10_000,
  platformAmount: 3000,
  routing: "payment" as const,
  feeBearer: "platform" as const,
  sellers: [
    { sellerId: "one", amount: 4000 },
    { sellerId: "two", amount: 3000 },
  ],
};
const destinations = [
  { sellerId: "one", subaccount: "ACCT_one" },
  { sellerId: "two", subaccount: "ACCT_two" },
];
function setup() {
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    if (init?.method === "GET") {
      return Response.json({
        status: true,
        data: {
          integration: 463_433,
          managed_by_integration: 463_433,
          domain: "test",
          subaccount_code: String(url).split("/").at(-1),
          currency: "NGN",
          active: true,
          is_verified: true,
        },
      });
    }
    return Response.json({
      status: true,
      data: {
        reference: "ref.123",
        authorization_url: "https://checkout.paystack.com/a",
        access_code: "a",
      },
    });
  });
  const client = createPaystackHostedClient({
    scope,
    apiKey: "sk_test_example",
    allowedCallbackOrigins: ["https://shop.example"],
    fetch: fetcher,
  });
  return { client, fetcher };
}

it("initializes a single payment with exact flat shares for two sellers", async () => {
  const { client, fetcher } = setup();
  expect(
    await client.initializeMarketplace(checkout, { allocation, destinations, maxSubaccounts: 10 }),
  ).toEqual({ provider: "paystack", url: "https://checkout.paystack.com/a", sessionId: "a" });
  const post = fetcher.mock.calls.find(([, init]) => init?.method === "POST");
  expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({
    amount: "10000",
    currency: "NGN",
    reference: "ref.123",
    split: {
      name: "ref.123",
      type: "flat",
      currency: "NGN",
      bearer_type: "account",
      subaccounts: [
        { subaccount: "ACCT_one", share: 4000 },
        { subaccount: "ACCT_two", share: 3000 },
      ],
    },
  });
});

it("does not initialize a split while any seller subaccount is unverified", async () => {
  const { client, fetcher } = setup();
  fetcher.mockImplementation(async (url, init) => {
    if (init?.method === "GET") {
      return Response.json({
        status: true,
        data: {
          integration: 463_433,
          managed_by_integration: 463_433,
          domain: "test",
          subaccount_code: String(url).split("/").at(-1),
          currency: "NGN",
          active: true,
          is_verified: String(url).endsWith("ACCT_two"),
        },
      });
    }
    return Response.json({ status: true, data: { reference: "ref.123" } });
  });
  await expect(
    client.initializeMarketplace(checkout, { allocation, destinations, maxSubaccounts: 10 }),
  ).rejects.toThrow("unavailable");
  expect(fetcher.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
});

it("rejects unsupported routing, fee responsibility, amounts, destination substitutions and limits before any payment", async () => {
  const { client, fetcher } = setup();
  const cases = [
    { allocation: { ...allocation, routing: "fulfillment" }, destinations, maxSubaccounts: 10 },
    { allocation: { ...allocation, feeBearer: "seller" }, destinations, maxSubaccounts: 10 },
    { allocation: { ...allocation, currency: "USD" }, destinations, maxSubaccounts: 10 },
    { allocation: { ...allocation, platformAmount: 3001 }, destinations, maxSubaccounts: 10 },
    {
      allocation: { ...allocation, sellers: [{ sellerId: "one", amount: 1.5 }] },
      destinations,
      maxSubaccounts: 10,
    },
    { allocation, destinations: [destinations[0]], maxSubaccounts: 10 },
    {
      allocation,
      destinations: [destinations[0], { sellerId: "two", subaccount: "ACCT_one" }],
      maxSubaccounts: 10,
    },
    { allocation, destinations, maxSubaccounts: 1 },
  ];
  for (const plan of cases) {
    await expect(client.initializeMarketplace(checkout, plan)).rejects.toThrow();
  }
  expect(fetcher).not.toHaveBeenCalled();
});

it("does not initialize a split in a currency absent from the documented split API", async () => {
  const { client, fetcher } = setup();
  await expect(
    client.initializeMarketplace(
      { ...checkout, amount: { ...checkout.amount, currency: "KES" } },
      { allocation: { ...allocation, currency: "KES" }, destinations, maxSubaccounts: 10 },
    ),
  ).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
});

it("does not issue a zero-value subaccount share", async () => {
  const { client, fetcher } = setup();
  const plan = {
    allocation: {
      ...allocation,
      platformAmount: 6000,
      sellers: [
        { sellerId: "one", amount: 4000 },
        { sellerId: "two", amount: 0 },
      ],
    },
    destinations,
    maxSubaccounts: 10,
  };
  await client.initializeMarketplace(checkout, plan);
  const post = fetcher.mock.calls.find(([, init]) => init?.method === "POST");
  expect(JSON.parse(String(post?.[1]?.body)).split.subaccounts).toEqual([
    { subaccount: "ACCT_one", share: 4000 },
  ]);
});

it("leaves a lost split initialization unresolved without retrying", async () => {
  const { client, fetcher } = setup();
  fetcher.mockImplementation(async (url, init) => {
    if (init?.method === "GET") {
      return Response.json({
        status: true,
        data: {
          integration: 463_433,
          managed_by_integration: 463_433,
          domain: "test",
          subaccount_code: String(url).split("/").at(-1),
          currency: "NGN",
          active: true,
          is_verified: true,
        },
      });
    }
    throw new Error("secret sk_test_example");
  });
  await expect(
    client.initializeMarketplace(checkout, { allocation, destinations, maxSubaccounts: 10 }),
  ).rejects.toThrow("could not be confirmed");
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
});

it("rejects a split if checkout requests a different routing requirement", async () => {
  const { client, fetcher } = setup();
  await expect(
    client.initializeMarketplace(
      {
        ...checkout,
        requirements: {
          style: "hosted",
          currency: "NGN",
          features: [],
          paymentMethods: [],
          marketplace: { timing: "fulfillment", feeBearer: "platform" },
        },
      },
      { allocation, destinations, maxSubaccounts: 10 },
    ),
  ).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
});

it("rejects an inactive seller account before initiating payment", async () => {
  const { client, fetcher } = setup();
  fetcher.mockImplementation(async (url, init) => {
    if (init?.method === "GET") {
      return Response.json({
        status: true,
        data: {
          integration: 463_433,
          managed_by_integration: 463_433,
          domain: "test",
          subaccount_code: String(url).split("/").at(-1),
          currency: "NGN",
          active: false,
          is_verified: true,
        },
      });
    }
    return Response.json({
      status: true,
      data: {
        reference: "ref.123",
        authorization_url: "https://checkout.paystack.com/a",
        access_code: "a",
      },
    });
  });
  await expect(
    client.initializeMarketplace(checkout, { allocation, destinations, maxSubaccounts: 10 }),
  ).rejects.toThrow();
  expect(fetcher.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
});

it("freezes checkout and seller shares before awaiting subaccount checks", async () => {
  const { client, fetcher } = setup();
  const cart = { ...checkout, amount: { ...checkout.amount } };
  const sellers = allocation.sellers.map((seller) => ({ ...seller }));
  fetcher.mockImplementation(async (url, init) => {
    if (init?.method === "GET") {
      cart.amount.amount = 1;
      cart.idempotencyKey = "other";
      sellers[0].amount = 1;
      return Response.json({
        status: true,
        data: {
          integration: 463_433,
          managed_by_integration: 463_433,
          domain: "test",
          subaccount_code: String(url).split("/").at(-1),
          currency: "NGN",
          active: true,
          is_verified: true,
        },
      });
    }
    return Response.json({
      status: true,
      data: {
        reference: "ref.123",
        authorization_url: "https://checkout.paystack.com/a",
        access_code: "a",
      },
    });
  });
  await expect(
    client.initializeMarketplace(cart, {
      allocation: { ...allocation, sellers },
      destinations,
      maxSubaccounts: 10,
    }),
  ).resolves.toMatchObject({ provider: "paystack" });
  const post = fetcher.mock.calls.find(([, init]) => init?.method === "POST");
  expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({
    amount: "10000",
    reference: "ref.123",
    split: {
      subaccounts: [
        { subaccount: "ACCT_one", share: 4000 },
        { subaccount: "ACCT_two", share: 3000 },
      ],
    },
  });
});
