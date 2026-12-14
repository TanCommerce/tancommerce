import { expect, it, vi } from "vite-plus/test";
import { createPaystackRefundClient } from "../src/index.ts";

const scope = { marketplace: "shop", account: "428626", environment: "test" } as const;
const input = {
  transactionId: "627178582",
  transactionReference: "transaction-123",
  amount: { amount: 10_000, currency: "NGN" },
  requestKey: `refund-${"a".repeat(64)}`,
};
const row = {
  id: 747_680,
  integration: 428_626,
  transaction: 627_178_582,
  domain: "test",
  currency: "NGN",
  amount: 10_000,
  status: "pending",
};
function setup(responder: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const fetcher = vi.fn<typeof fetch>(async (url, init) => responder(String(url), init));
  return {
    fetcher,
    client: createPaystackRefundClient({ scope, apiKey: "sk_test_fixture", fetch: fetcher }),
  };
}

it("submits the exact reserved money once with a stable scoped Paystack reference", async () => {
  const { client, fetcher } = setup((_url, init) => {
    const reference = JSON.parse(String(init?.body)).reference;
    return Response.json({
      status: true,
      data: {
        ...row,
        reference,
        transaction: {
          id: row.transaction,
          reference: input.transactionReference,
          domain: "test",
          currency: "NGN",
        },
      },
    });
  });
  const reference = client.referenceFor(input.requestKey);
  expect(reference).toMatch(/^[a-zA-Z0-9_-]{8,64}$/);
  expect(await client.submitOnce(input)).toEqual({
    status: "observed",
    refundId: "747680",
    providerStatus: "pending",
    reference,
  });
  expect(fetcher).toHaveBeenCalledOnce();
  const [url, init] = fetcher.mock.calls[0];
  expect(url).toBe("https://api.paystack.co/refund");
  expect(init?.redirect).toBe("error");
  expect(JSON.parse(String(init?.body))).toEqual({
    transaction: input.transactionReference,
    amount: 10_000,
    currency: "NGN",
    reference,
  });
});

it("reconciles the original reference with integration, transaction, environment and amount checks", async () => {
  const { client, fetcher } = setup((url) =>
    Response.json({
      status: true,
      data: [
        { ...row, reference: new URL(url).searchParams.get("reference"), status: "processed" },
      ],
      meta: { total: 1, page: 1, pageCount: 1 },
    }),
  );
  const reference = client.referenceFor(input.requestKey);
  expect(await client.inspect(input)).toEqual({
    status: "observed",
    refundId: "747680",
    providerStatus: "processed",
    reference,
  });
  expect(fetcher.mock.calls[0]?.[0]).toBe(`https://api.paystack.co/refund?reference=${reference}`);
  expect(fetcher.mock.calls[0]?.[1]?.method).toBe("GET");
});

it("matches a full-width transaction ID and rejects ambiguous provider money", async () => {
  const fullWidth = { ...input, transactionId: "9007199254740993" };
  const { client } = setup(
    (url) =>
      new Response(
        `{"status":true,"data":[{"id":747680,"reference":"${new URL(url).searchParams.get("reference")}","integration":428626,"transaction":9007199254740993,"domain":"test","currency":"NGN","amount":10000,"status":"processed"}],"meta":{"total":1,"page":1,"pageCount":1}}`,
      ),
  );
  expect(await client.inspect(fullWidth)).toMatchObject({ status: "observed", refundId: "747680" });
  const fractional = setup(
    (url) =>
      new Response(
        `{"status":true,"data":[{"id":747680,"reference":"${new URL(url).searchParams.get("reference")}","integration":428626,"transaction":9007199254740993,"domain":"test","currency":"NGN","amount":10000.0000000000000001,"status":"processed"}],"meta":{"total":1,"page":1,"pageCount":1}}`,
      ),
  );
  expect(await fractional.client.inspect(fullWidth)).toEqual({ status: "unresolved" });
  const submission = setup((_url, init) => {
    const reference = JSON.parse(String(init?.body)).reference;
    return new Response(
      `{"status":true,"data":{"id":18446744073709551615,"reference":"${reference}","integration":428626,"transaction":{"id":9007199254740993,"reference":"transaction-123","domain":"test","currency":"NGN"},"domain":"test","currency":"NGN","amount":10000,"status":"pending"}}`,
    );
  });
  expect(await submission.client.submitOnce(fullWidth)).toMatchObject({
    status: "observed",
    refundId: "18446744073709551615",
  });
});

it("keeps timeouts and duplicate conflicts unknown without retrying", async () => {
  for (const responder of [
    () => {
      throw new Error("sk_test_fixture");
    },
    () => new Response("conflict", { status: 409 }),
  ]) {
    const { client, fetcher } = setup(responder);
    expect(await client.submitOnce(input)).toEqual({ status: "unknown" });
    expect(fetcher).toHaveBeenCalledOnce();
  }
});

it("does not accept empty, ambiguous, wrong-scope or mismatched lookup results", async () => {
  for (const alter of [
    () => [],
    (r: typeof row & { reference: string | null }) => [r, r],
    (r: typeof row & { reference: string | null }) => [{ ...r, integration: 999 }],
    (r: typeof row & { reference: string | null }) => [{ ...r, transaction: 999 }],
    (r: typeof row & { reference: string | null }) => [{ ...r, domain: "live" }],
    (r: typeof row & { reference: string | null }) => [{ ...r, amount: 1 }],
    (r: typeof row & { reference: string | null }) => [{ ...r, currency: "USD" }],
    (r: typeof row & { reference: string | null }) => [{ ...r, status: "new-unknown-status" }],
  ]) {
    const { client } = setup((url) =>
      Response.json({
        status: true,
        data: alter({ ...row, reference: new URL(url).searchParams.get("reference") }),
        meta: { total: 1, page: 1, pageCount: 1 },
      }),
    );
    expect(await client.inspect(input)).toEqual({ status: "unresolved" });
  }
});

it("rejects invalid money and identifiers before network access", async () => {
  const { client, fetcher } = setup(() => Response.json({}));
  for (const invalid of [
    { ...input, transactionId: "01" },
    { ...input, transactionReference: "../unsafe" },
    { ...input, amount: { amount: 0, currency: "NGN" } },
    { ...input, amount: { amount: 1.1, currency: "NGN" } },
    { ...input, amount: { amount: 1, currency: "JPY" } },
    { ...input, requestKey: "x" },
  ]) {
    expect(await client.submitOnce(invalid)).toEqual({ status: "not_started" });
  }
  expect(fetcher).not.toHaveBeenCalled();
});

it("freezes the expected payment and amount before awaiting the provider", async () => {
  const mutable = { ...input, amount: { ...input.amount } };
  const { client } = setup(async (_url, init) => {
    const reference = JSON.parse(String(init?.body)).reference;
    mutable.transactionId = "999";
    mutable.transactionReference = "altered";
    mutable.amount.amount = 1;
    mutable.requestKey = "another-request-identity";
    return Response.json({
      status: true,
      data: {
        ...row,
        reference,
        transaction: {
          id: row.transaction,
          reference: input.transactionReference,
          domain: "test",
          currency: "NGN",
        },
      },
    });
  });
  expect((await client.submitOnce(mutable)).status).toBe("observed");
});

it("scopes references and rejects untrustworthy submission and lookup responses", async () => {
  const { client } = setup((_url, init) => {
    if (init?.method === "POST") {
      return Response.json({
        status: true,
        data: {
          ...row,
          reference: "wrong",
          transaction: {
            id: row.transaction,
            reference: input.transactionReference,
            domain: "test",
            currency: "NGN",
          },
        },
      });
    }
    return Response.json({
      status: true,
      data: [{ ...row, reference: client.referenceFor(input.requestKey) }],
      meta: { total: 2, page: 1, pageCount: 2 },
    });
  });
  const other = createPaystackRefundClient({
    scope: { ...scope, marketplace: "other" },
    apiKey: "sk_test_fixture",
  });
  expect(client.referenceFor(input.requestKey)).not.toBe(other.referenceFor(input.requestKey));
  expect(await client.submitOnce(input)).toEqual({ status: "unknown" });
  expect(await client.inspect(input)).toEqual({ status: "unresolved" });
  expect(() => createPaystackRefundClient({ scope, apiKey: "sk_live_fixture" })).toThrow();
});
