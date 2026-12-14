import { expect, it, vi } from "vite-plus/test";
import { createPaystackHostedClient } from "../src/index.ts";

const scope = { marketplace: "shop", account: "merchant", environment: "test" } as const;
const checkout = {
  orderDraftId: "order1",
  customerEmail: "buyer@example.com",
  amount: { amount: 5500, currency: "NGN" },
  successUrl: "https://shop.example/return",
  cancelUrl: "https://shop.example/cancel",
  idempotencyKey: "ref.123",
};

it("initializes a hosted payment with the exact server amount and stable reference", async () => {
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({
      status: true,
      data: {
        reference: "ref.123",
        authorization_url: "https://checkout.paystack.com/a",
        access_code: "a",
      },
    }),
  );
  const client = createPaystackHostedClient({
    scope,
    apiKey: "sk_test_example",
    allowedCallbackOrigins: ["https://shop.example"],
    fetch: fetcher,
  });
  expect(await client.initialize(checkout)).toEqual({
    provider: "paystack",
    url: "https://checkout.paystack.com/a",
    sessionId: "a",
  });
  const [url, request] = fetcher.mock.calls[0];
  expect(url).toBe("https://api.paystack.co/transaction/initialize");
  expect(JSON.parse(String(request?.body))).toEqual({
    email: "buyer@example.com",
    amount: "5500",
    currency: "NGN",
    reference: "ref.123",
    callback_url: "https://shop.example/return",
  });
  expect(request?.redirect).toBe("error");
});

it("rejects unsafe inputs and mismatched provider responses", async () => {
  const fetcher = vi.fn(async () =>
    Response.json({
      status: true,
      data: {
        reference: "other",
        authorization_url: "https://checkout.paystack.com/a",
        access_code: "a",
      },
    }),
  );
  const client = createPaystackHostedClient({
    scope,
    apiKey: "sk_test_example",
    allowedCallbackOrigins: ["https://shop.example"],
    fetch: fetcher,
  });
  await expect(
    client.initialize({ ...checkout, successUrl: "https://attacker.example" }),
  ).rejects.toThrow();
  await expect(client.initialize({ ...checkout, idempotencyKey: "bad_ref" })).rejects.toThrow();
  await expect(
    client.initialize({ ...checkout, amount: { amount: 1.5, currency: "NGN" } }),
  ).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
  await expect(client.initialize(checkout)).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledOnce();
  expect(() =>
    createPaystackHostedClient({
      scope,
      apiKey: "sk_live_wrong",
      allowedCallbackOrigins: ["https://shop.example"],
      fetch: fetcher,
    }),
  ).toThrow();
});

it("independently verifies paid status, amount, currency, reference and environment", async () => {
  const verified = {
    status: true,
    data: {
      id: 123,
      status: "success",
      reference: "ref.123",
      amount: 5500,
      currency: "NGN",
      domain: "test",
    },
  };
  const fetcher = vi.fn(async () => Response.json(verified));
  const client = createPaystackHostedClient({
    scope,
    apiKey: "sk_test_example",
    allowedCallbackOrigins: ["https://shop.example"],
    fetch: fetcher,
  });
  const expected = { reference: "ref.123", amount: { amount: 5500, currency: "NGN" } };
  expect(await client.verify(expected)).toEqual({
    status: "verified_paid",
    reference: "ref.123",
    paymentId: "123",
    amount: expected.amount,
  });
  for (const data of [
    { amount: 5499 },
    { currency: "USD" },
    { reference: "other" },
    { domain: "live" },
    { status: "pending" },
    { id: "18446744073709551616" },
    { id: "0" },
  ]) {
    fetcher.mockImplementationOnce(async () =>
      Response.json({ ...verified, data: { ...verified.data, ...data } }),
    );
    expect(await client.verify(expected)).toEqual({ status: "unresolved" });
  }
  fetcher.mockImplementationOnce(async () =>
    Response.json({ ...verified, data: { ...verified.data, id: "18446744073709551615" } }),
  );
  expect(await client.verify(expected)).toMatchObject({
    status: "verified_paid",
    paymentId: "18446744073709551615",
  });
});

it("preserves the exact unsigned 64-bit transaction ID from the provider JSON", async () => {
  const expected = { reference: "ref.123", amount: { amount: 5500, currency: "NGN" } };
  const fetcher = vi.fn<typeof fetch>(
    async () =>
      new Response(
        '{"status":true,"data":{"id":9007199254740993,"status":"success","reference":"ref.123","amount":5500,"currency":"NGN","domain":"test"}}',
      ),
  );
  const client = createPaystackHostedClient({
    scope,
    apiKey: "sk_test_example",
    allowedCallbackOrigins: ["https://shop.example"],
    fetch: fetcher,
  });
  expect(await client.verify(expected)).toMatchObject({
    status: "verified_paid",
    paymentId: "9007199254740993",
  });
  fetcher.mockResolvedValueOnce(
    new Response(
      '{"status":true,"data":{"id":18446744073709551615,"status":"success","reference":"ref.123","amount":5500,"currency":"NGN","domain":"test"}}',
    ),
  );
  expect(await client.verify(expected)).toMatchObject({
    status: "verified_paid",
    paymentId: "18446744073709551615",
  });
  fetcher.mockResolvedValueOnce(
    new Response(
      '{"status":true,"data":{"id":18446744073709551616,"status":"success","reference":"ref.123","amount":5500,"currency":"NGN","domain":"test"}}',
    ),
  );
  expect(await client.verify(expected)).toEqual({ status: "unresolved" });
  fetcher.mockResolvedValueOnce(
    new Response(
      '{"status":true,"data":{"id":123,"status":"success","reference":"ref.123","amount":5500.0000000000000001,"currency":"NGN","domain":"test"}}',
    ),
  );
  expect(await client.verify(expected)).toEqual({ status: "unresolved" });
});

it("freezes the expected amount and reference while verification is in flight", async () => {
  const expected = { reference: "ref.123", amount: { amount: 5500, currency: "NGN" } };
  const fetcher = vi.fn(async () => {
    expected.amount.amount = 1;
    expected.reference = "other";
    return Response.json({
      status: true,
      data: {
        id: 123,
        status: "success",
        reference: "other",
        amount: 1,
        currency: "NGN",
        domain: "test",
      },
    });
  });
  const client = createPaystackHostedClient({
    scope,
    apiKey: "sk_test_example",
    allowedCallbackOrigins: ["https://shop.example"],
    fetch: fetcher,
  });
  expect(await client.verify(expected)).toEqual({ status: "unresolved" });
});

it("leaves a lost initialization response unresolved without retrying", async () => {
  const fetcher = vi.fn(async () => {
    throw new Error("timeout containing sk_test_example");
  });
  const client = createPaystackHostedClient({
    scope,
    apiKey: "sk_test_example",
    allowedCallbackOrigins: ["https://shop.example"],
    fetch: fetcher,
  });
  await expect(client.initialize(checkout)).rejects.toThrow("could not be confirmed");
  expect(fetcher).toHaveBeenCalledOnce();
  expect(await client.verify({ reference: "ref.123", amount: checkout.amount })).toEqual({
    status: "unresolved",
  });
});

it("rejects a provider response with an untrusted checkout destination", async () => {
  const fetcher = vi.fn(async () =>
    Response.json({
      status: true,
      data: {
        reference: "ref.123",
        authorization_url: "https://checkout.paystack.com.attacker.example/a",
        access_code: "a",
      },
    }),
  );
  const client = createPaystackHostedClient({
    scope,
    apiKey: "sk_test_example",
    allowedCallbackOrigins: ["https://shop.example"],
    fetch: fetcher,
  });
  await expect(client.initialize(checkout)).rejects.toThrow("Invalid Paystack checkout URL");
});
