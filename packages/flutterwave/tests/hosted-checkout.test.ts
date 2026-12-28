import { expect, it, vi } from "vite-plus/test";
import type { PaymentProviderScope } from "tancommerce/payment-provider";
import { createFlutterwaveOrderClient } from "../src/index.ts";

const scope: PaymentProviderScope = {
  marketplace: "shop",
  account: "merchant",
  environment: "test",
};
const input = {
  orderDraftId: "checkout-id",
  customerEmail: "buyer@example.test",
  amount: { amount: 12_345, currency: "NGN" },
  successUrl: "https://shop.example.test/payments/return",
  cancelUrl: "https://shop.example.test/payments/cancel",
  idempotencyKey: "flw-01234567890123456789012345678901234567",
  metadata: { checkout: "checkout-id" },
  requirements: {
    style: "hosted" as const,
    currency: "NGN",
    paymentMethods: ["card"],
    features: [],
  },
};
const preparation = {
  customer: {
    address: {
      city: "Lagos",
      country: "NG",
      line1: "1 Test Road",
      postal_code: "100001",
      state: "Lagos",
    },
    name: { first: "Ada", last: "Lovelace" },
    phone: { country_code: "234", number: "8012345678" },
  },
  paymentMethod: { type: "card" },
};
function orderResponse(
  overrides: {
    reference?: string;
    amount?: number;
    currency?: string;
    status?: string;
    nextAction?: { type: string; redirect_url?: { url: string } };
  } = {},
) {
  return {
    status: "success",
    data: {
      id: "order_123",
      amount: overrides.amount ?? 123.45,
      currency: overrides.currency ?? "NGN",
      reference: overrides.reference ?? input.idempotencyKey,
      status: overrides.status ?? "pending",
      next_action: overrides.nextAction ?? {
        type: "redirect_url",
        redirect_url: { url: "https://checkout.flutterwave.com/pay/session" },
      },
    },
  };
}
function setup(
  respond: (url: string, init?: RequestInit) => Response | Promise<Response> = () =>
    Response.json(orderResponse()),
  assertAccount: (accountScope: PaymentProviderScope) => boolean | Promise<boolean> = async () =>
    true,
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
  const client = createFlutterwaveOrderClient({
    scope,
    clientId: "fixture-id",
    clientSecret: "fixture-secret",
    assertAccount,
    prepareOrder: async () => preparation,
    verifiedCurrencies: ["NGN"],
    verifiedPaymentMethods: ["card"],
    fetch: fetcher,
  });
  return { client, fetcher };
}

it("creates a v4 Orchestrator redirect order with the frozen amount and stable reference", async () => {
  const { client, fetcher } = setup();
  expect(await client.initialize({ ...input, reference: input.idempotencyKey })).toEqual({
    provider: "flutterwave",
    sessionId: "order_123",
    url: "https://checkout.flutterwave.com/pay/session",
  });
  expect(fetcher.mock.calls[1]?.[0]).toBe(
    "https://developersandbox-api.flutterwave.com/orchestration/direct-orders",
  );
  const request = fetcher.mock.calls[1]?.[1];
  expect(request?.method).toBe("POST");
  expect(new Headers(request?.headers).get("x-idempotency-key")).toBe(input.idempotencyKey);
  expect(new Headers(request?.headers).get("x-trace-id")).toMatch(/^tcflw-/);
  expect(JSON.parse(String(request?.body))).toMatchObject({
    amount: 123.45,
    currency: "NGN",
    reference: input.idempotencyKey,
    redirect_url: input.successUrl,
    customer: { email: input.customerEmail },
    payment_method: { type: "card" },
    meta: input.metadata,
  });
});

it("accepts Flutterwave's documented v4 sandbox redirect host", async () => {
  const { client } = setup(() =>
    Response.json(
      orderResponse({
        nextAction: {
          type: "redirect_url",
          redirect_url: {
            url: "https://developer-sandbox-ui-sit.flutterwave.cloud/redirects?card&token=fixture",
          },
        },
      }),
    ),
  );

  expect(await client.initialize({ ...input, reference: input.idempotencyKey })).toEqual({
    provider: "flutterwave",
    sessionId: "order_123",
    url: "https://developer-sandbox-ui-sit.flutterwave.cloud/redirects?card&token=fixture",
  });
});

it("keeps account verification around the v4 order request", async () => {
  const assertAccount = vi.fn(async () => true);
  const { client } = setup(() => Response.json(orderResponse()), assertAccount);
  const accepted = await client.initialize({ ...input, reference: input.idempotencyKey });
  expect("status" in accepted).toBe(false);
  expect(assertAccount).toHaveBeenCalledTimes(2);
  const unavailable = setup(
    () => Response.json(orderResponse()),
    async () => false,
  );
  expect(
    await unavailable.client.initialize({ ...input, reference: input.idempotencyKey }),
  ).toEqual({
    status: "not_started",
  });
  expect(unavailable.fetcher).not.toHaveBeenCalled();
});

it("checks host account binding before a read-only OAuth credential probe", async () => {
  const assertAccount = vi.fn(async () => true);
  const { client, fetcher } = setup(undefined, assertAccount);
  expect(await client.checkConnection()).toEqual({ status: "authenticated" });
  expect(assertAccount).toHaveBeenCalledOnce();
  expect(fetcher).toHaveBeenCalledOnce();
  expect(fetcher.mock.calls[0]?.[0]).toBe(
    "https://idp.flutterwave.com/realms/flutterwave/protocol/openid-connect/token",
  );
  const denied = setup(undefined, async () => false);
  await expect(denied.client.checkConnection()).rejects.toThrow(
    "Flutterwave connection could not be verified",
  );
  expect(denied.fetcher).not.toHaveBeenCalled();
});

it("rejects mismatched orders, non-redirect actions and untrusted redirect origins", async () => {
  for (const response of [
    orderResponse({ reference: "another-order" }),
    orderResponse({ amount: 123.46 }),
    orderResponse({ currency: "USD" }),
    orderResponse({ status: "failed" }),
    orderResponse({ nextAction: { type: "requires_otp" } }),
    orderResponse({
      nextAction: { type: "redirect_url", redirect_url: { url: "https://attacker.test/pay" } },
    }),
    orderResponse({
      nextAction: {
        type: "redirect_url",
        redirect_url: { url: "https://checkout.flutterwave.cloud.attacker.test/pay" },
      },
    }),
    orderResponse({
      nextAction: {
        type: "redirect_url",
        redirect_url: { url: "https://checkout.flutterwave.com:8443/pay" },
      },
    }),
  ]) {
    const { client } = setup(() => Response.json(response));
    expect(await client.initialize({ ...input, reference: input.idempotencyKey })).toEqual({
      status: "unknown",
    });
  }
});

it("rejects invalid requests before authentication and treats transport errors as unknown", async () => {
  const invalid = setup();
  expect(await invalid.client.initialize({ ...input, reference: "bad" })).toEqual({
    status: "not_started",
  });
  expect(
    await invalid.client.initialize({
      ...input,
      reference: "12345678901",
      idempotencyKey: "12345678901",
    }),
  ).toEqual({ status: "not_started" });
  expect(invalid.fetcher).not.toHaveBeenCalled();
  const failed = setup(() => {
    throw new Error("fixture-secret");
  });
  expect(await failed.client.initialize({ ...input, reference: input.idempotencyKey })).toEqual({
    status: "unknown",
  });
});

it("rejects marketplace, unsupported-method and mismatched-currency requirements before auth", async () => {
  const configured = setup();
  for (const requirements of [
    {
      ...input.requirements,
      marketplace: { timing: "payment" as const, feeBearer: "platform" as const },
    },
    { ...input.requirements, paymentMethods: ["bank_transfer"] },
    { ...input.requirements, currency: "USD" },
  ]) {
    expect(
      await configured.client.initialize({
        ...input,
        reference: input.idempotencyKey,
        requirements,
      }),
    ).toEqual({ status: "not_started" });
  }
  expect(configured.fetcher).not.toHaveBeenCalled();
});
