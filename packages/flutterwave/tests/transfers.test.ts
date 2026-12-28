import { expect, it, vi } from "vite-plus/test";
import type { PaymentProviderScope } from "tancommerce/payment-provider";
import { createFlutterwaveTransferClient } from "../src/index.ts";

const scope: PaymentProviderScope = {
  marketplace: "market-a",
  account: "merchant-test",
  environment: "test",
};
const input = {
  sellerId: "seller-a",
  recipientId: "recipient_123",
  senderId: "sender_123",
  reference: "tc-movement-123456789",
  idempotencyKey: "tc-transfer-request-123456789",
  narration: "TanCommerce seller fulfillment",
  amount: { amount: 2700, currency: "NGN" },
};
const window = {
  from: "2026-12-13T10:00:00.000Z",
  to: "2026-12-13T10:05:00.000Z",
};
type TransferFixture = {
  id: string;
  reference: string;
  status: string;
  source_currency: string;
  destination_currency: string;
  amount: { value: number; applies_to: string };
  recipient: { id: string };
  sender: { id: string };
  created_datetime?: string;
};
function transfer(overrides: Partial<TransferFixture> = {}) {
  return {
    id: "transfer_123",
    reference: input.reference,
    status: "PENDING",
    source_currency: "NGN",
    destination_currency: "NGN",
    amount: { value: 2700, applies_to: "destination_currency" },
    recipient: { id: input.recipientId },
    sender: { id: input.senderId },
    created_datetime: "2026-12-13T10:02:00.000Z",
    ...overrides,
  };
}
function setup(
  respond: (url: string, init?: RequestInit) => Response | Promise<Response> = () =>
    Response.json({ status: "success", data: transfer() }, { status: 201 }),
  assertAccount: (value: Readonly<PaymentProviderScope>) => boolean | Promise<boolean> = async () =>
    true,
  assertSellerRecipient: (value: {
    scope: Readonly<PaymentProviderScope>;
    sellerId: string;
    recipientId: string;
    currency: string;
  }) => boolean | Promise<boolean> = async () => true,
  assertSenderFunding: (value: {
    scope: Readonly<PaymentProviderScope>;
    senderId: string;
    amount: { amount: number; currency: string };
  }) => boolean | Promise<boolean> = async () => true,
  extraOptions: Pick<
    Parameters<typeof createFlutterwaveTransferClient>[0],
    "sandboxScenarioKey"
  > = {},
) {
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    if (
      String(url) === "https://idp.flutterwave.com/realms/flutterwave/protocol/openid-connect/token"
    ) {
      return Response.json({
        access_token: "token-fixture",
        token_type: "Bearer",
        expires_in: 600,
      });
    }
    return respond(String(url), init);
  });
  const client = createFlutterwaveTransferClient({
    scope,
    clientId: "fixture-id",
    clientSecret: "fixture-secret",
    verifiedCurrencies: ["NGN"],
    assertAccount,
    assertSenderFunding,
    assertSellerRecipient,
    fetch: fetcher,
    ...extraOptions,
  });
  return { client, fetcher };
}

it("submits one scoped same-currency transfer with exact minor units and provider idempotency", async () => {
  const assertAccount = vi.fn(async () => true);
  const assertSellerRecipient = vi.fn(async () => true);
  const { client, fetcher } = setup(undefined, assertAccount, assertSellerRecipient);
  expect(await client.submitOnce(input)).toEqual({
    status: "observed",
    transferId: "transfer_123",
    reference: input.reference,
    providerStatus: "PENDING",
    amount: input.amount,
  });
  expect(assertAccount).toHaveBeenCalledOnce();
  expect(assertSellerRecipient).toHaveBeenCalledWith({
    scope,
    sellerId: input.sellerId,
    recipientId: input.recipientId,
    currency: "NGN",
  });
  expect(String(fetcher.mock.calls[1]?.[0])).toBe(
    "https://developersandbox-api.flutterwave.com/transfers",
  );
  const request = fetcher.mock.calls[1]?.[1];
  expect(request?.method).toBe("POST");
  expect(new Headers(request?.headers).get("x-idempotency-key")).toBe(input.idempotencyKey);
  expect(new Headers(request?.headers).get("x-trace-id")).toMatch(/^tcflw-/);
  expect(new Headers(request?.headers).get("x-scenario-key")).toBeNull();
  expect(JSON.parse(String(request?.body))).toEqual({
    action: "instant",
    reference: input.reference,
    narration: input.narration,
    payment_instruction: {
      source_currency: "NGN",
      destination_currency: "NGN",
      amount: { value: 2700, applies_to: "destination_currency" },
      recipient_id: input.recipientId,
      sender_id: input.senderId,
    },
  });
});

it("sends an explicit successful scenario only on v4 sandbox transfer creation", async () => {
  const configured = setup(
    (_url, init) =>
      init?.method === "GET"
        ? Response.json({
            status: "success",
            data: { cursor: { has_more_items: false }, transfers: [transfer()] },
          })
        : Response.json({ status: "success", data: transfer() }, { status: 201 }),
    undefined,
    undefined,
    undefined,
    { sandboxScenarioKey: "scenario:successful" },
  );
  expect(await configured.client.submitOnce(input)).toMatchObject({ status: "observed" });
  const post = configured.fetcher.mock.calls[1]?.[1];
  expect(new Headers(post?.headers).get("x-scenario-key")).toBe("scenario:successful");

  expect(await configured.client.inspectByReference(input, window)).toMatchObject({
    status: "observed",
  });
  const get = configured.fetcher.mock.calls[2]?.[1];
  expect(new Headers(get?.headers).get("x-scenario-key")).toBeNull();
});

it("rejects unknown sandbox scenarios and refuses them for live scope", () => {
  const base = {
    clientId: "fixture-id",
    clientSecret: "fixture-secret",
    verifiedCurrencies: ["NGN"],
    assertAccount: async () => true,
    assertSenderFunding: async () => true,
    assertSellerRecipient: async () => true,
    fetch: vi.fn<typeof fetch>(),
  };
  expect(() =>
    createFlutterwaveTransferClient({
      ...base,
      scope,
      // @ts-expect-error Verify runtime validation for untyped JavaScript callers.
      sandboxScenarioKey: "scenario:unknown",
    }),
  ).toThrow("Invalid Flutterwave transfer configuration");
  const liveScenario = {
    ...base,
    scope: { ...scope, environment: "live" },
    sandboxScenarioKey: "scenario:successful",
  } satisfies Parameters<typeof createFlutterwaveTransferClient>[0];
  expect(() => createFlutterwaveTransferClient(liveScenario)).toThrow(
    "Invalid Flutterwave transfer configuration",
  );
});

it("runs the sender funding check immediately before its one transfer request", async () => {
  const order: Array<string> = [];
  const fetcher = vi.fn<typeof fetch>(async (url) => {
    if (
      String(url) === "https://idp.flutterwave.com/realms/flutterwave/protocol/openid-connect/token"
    ) {
      order.push("oauth");
      return Response.json({
        access_token: "token-fixture",
        token_type: "Bearer",
        expires_in: 600,
      });
    }
    order.push("transfer");
    return Response.json({ status: "success", data: transfer() }, { status: 201 });
  });
  const client = createFlutterwaveTransferClient({
    scope,
    clientId: "fixture-id",
    clientSecret: "fixture-secret",
    verifiedCurrencies: ["NGN"],
    assertAccount: async () => true,
    assertSellerRecipient: async () => true,
    assertSenderFunding: async (value) => {
      order.push("funding");
      expect(value).toEqual({ scope, senderId: input.senderId, amount: input.amount });
      return true;
    },
    fetch: fetcher,
  });
  expect(await client.submitOnce(input)).toMatchObject({ status: "observed" });
  expect(order).toEqual(["oauth", "funding", "transfer"]);
});

it("stops before authentication when the merchant or seller recipient is not authorized", async () => {
  const unavailable = setup(undefined, async () => false);
  expect(await unavailable.client.submitOnce(input)).toEqual({ status: "not_started" });
  expect(unavailable.fetcher).not.toHaveBeenCalled();
  const unlinked = setup(
    undefined,
    async () => true,
    async () => false,
  );
  expect(await unlinked.client.submitOnce(input)).toEqual({ status: "not_started" });
  expect(unlinked.fetcher).not.toHaveBeenCalled();
});

it("rechecks sender ownership and available funds before transfer and does not post if unavailable", async () => {
  const assertSenderFunding = vi.fn(async () => false);
  const configured = setup(
    undefined,
    async () => true,
    async () => true,
    assertSenderFunding,
  );
  expect(await configured.client.submitOnce(input)).toEqual({ status: "not_started" });
  expect(assertSenderFunding).toHaveBeenCalledWith({
    scope,
    senderId: input.senderId,
    amount: input.amount,
  });
  expect(
    configured.fetcher.mock.calls.some(
      ([url, init]) => String(url).endsWith("/transfers") && init?.method === "POST",
    ),
  ).toBe(false);
});

it("rejects malformed money, identity and reference windows before provider access", async () => {
  const { client, fetcher } = setup();
  expect(await client.submitOnce({ ...input, amount: { amount: 0, currency: "NGN" } })).toEqual({
    status: "not_started",
  });
  expect(await client.submitOnce({ ...input, reference: "bad/../../reference" })).toEqual({
    status: "not_started",
  });
  expect(await client.submitOnce({ ...input, amount: { amount: 10, currency: "USD" } })).toEqual({
    status: "not_started",
  });
  expect(await client.inspectByReference(input, { from: window.to, to: window.from })).toEqual({
    status: "unresolved",
  });
  expect(fetcher).not.toHaveBeenCalled();
});

it("keeps uncertain transfers unknown without resubmitting and rejects mismatched responses", async () => {
  const outage = setup(() => new Response(null, { status: 503 }));
  expect(await outage.client.submitOnce(input)).toEqual({ status: "unknown" });
  expect(outage.fetcher).toHaveBeenCalledTimes(2);

  for (const result of [
    transfer({ reference: "another-transfer" }),
    transfer({ status: "SUCCEEDED" }),
    transfer({ amount: { value: 2700.01, applies_to: "destination_currency" } }),
    transfer({ recipient: { id: "another-recipient" } }),
    transfer({ sender: { id: "another-sender" } }),
  ]) {
    const configured = setup(() => Response.json({ status: "success", data: result }));
    expect(await configured.client.submitOnce(input)).toEqual({ status: "unknown" });
  }
});

it("reconciles one exact transfer by seller, recipient, currency, reference and bounded time", async () => {
  const configured = setup((url, init) => {
    const parsed = new URL(url);
    expect(parsed.pathname).toBe("/transfers");
    expect(new Headers(init?.headers).get("x-trace-id")).toMatch(/^tcflw-read-[0-9a-f-]{36}-0$/);
    expect(parsed.searchParams.get("from")).toBe(window.from);
    expect(parsed.searchParams.get("to")).toBe(window.to);
    expect(parsed.searchParams.get("recipient_id")).toBe(input.recipientId);
    expect(parsed.searchParams.get("sender_id")).toBe(input.senderId);
    return Response.json({
      status: "success",
      data: { cursor: { has_more_items: false }, transfers: [transfer()] },
    });
  });
  expect(await configured.client.inspectByReference(input, window)).toEqual({
    status: "observed",
    transferId: "transfer_123",
    reference: input.reference,
    providerStatus: "PENDING",
    amount: input.amount,
  });
  expect(configured.fetcher).toHaveBeenCalledTimes(2);
});

it("freezes the transfer identity and amount before awaiting account checks", async () => {
  const value = {
    ...input,
    amount: { ...input.amount },
  };
  const configured = setup();
  const submitted = configured.client.submitOnce(value);
  value.reference = "changed-reference";
  value.amount.amount = 9999;
  expect(await submitted).toMatchObject({
    status: "observed",
    reference: input.reference,
    amount: input.amount,
  });
  const request = configured.fetcher.mock.calls[1]?.[1];
  expect(JSON.parse(String(request?.body))).toMatchObject({
    reference: input.reference,
    payment_instruction: { amount: { value: input.amount.amount } },
  });
});

it("keeps missing, duplicate, malformed and overlong transfer histories unresolved", async () => {
  for (const transfers of [[], [transfer(), transfer()]]) {
    const configured = setup(() =>
      Response.json({ status: "success", data: { cursor: { has_more_items: false }, transfers } }),
    );
    expect(await configured.client.inspectByReference(input, window)).toEqual({
      status: "unresolved",
    });
  }
  const withoutDate: Partial<TransferFixture> = { ...transfer() };
  delete withoutDate.created_datetime;
  for (const candidate of [
    transfer({ created_datetime: "2026-12-13T10:06:00.000Z" }),
    transfer({ created_datetime: "not-a-date" }),
    withoutDate,
  ]) {
    const configured = setup(() =>
      Response.json({
        status: "success",
        data: { cursor: { has_more_items: false }, transfers: [candidate] },
      }),
    );
    expect(await configured.client.inspectByReference(input, window)).toEqual({
      status: "unresolved",
    });
  }
  const malformed = setup(() =>
    Response.json({ status: "success", data: { cursor: { has_more_items: true }, transfers: [] } }),
  );
  expect(await malformed.client.inspectByReference(input, window)).toEqual({
    status: "unresolved",
  });

  let page = 0;
  const tooMany = setup(() => {
    page += 1;
    return Response.json({
      status: "success",
      data: { cursor: { has_more_items: true, next: `cursor-${page}` }, transfers: [] },
    });
  });
  expect(await tooMany.client.inspectByReference(input, window)).toEqual({ status: "unresolved" });
  expect(tooMany.fetcher).toHaveBeenCalledTimes(11);
  const traceIds = tooMany.fetcher.mock.calls
    .slice(1)
    .map(([, init]) => new Headers(init?.headers).get("x-trace-id"));
  expect(new Set(traceIds).size).toBe(10);
});
