import { createHash } from "node:crypto";
import { expect, it, vi } from "vite-plus/test";
import { createFlutterwaveMarketplaceRefundAdapter } from "../src/index.ts";

const scope = { marketplace: "shop", account: "merchant", environment: "test" } as const;
const input = {
  chargeId: "chg_123",
  amount: { amount: 29, currency: "NGN" },
  reason: "requested_by_customer" as const,
  requestId: "refund-1234567890",
};
const marker = createHash("sha256")
  .update(JSON.stringify(["tancommerce/flutterwave/refund/v1", input.requestId]))
  .digest("hex");

function setup(assertAccount: () => boolean | Promise<boolean> = () => true) {
  const fetcher = vi.fn<typeof fetch>(async (value) => {
    const url = String(value);
    if (url === "https://idp.flutterwave.com/realms/flutterwave/protocol/openid-connect/token") {
      return Response.json({
        access_token: "fixture-token",
        token_type: "Bearer",
        expires_in: 600,
      });
    }
    if (url.endsWith("/refunds")) {
      return Response.json({
        status: "success",
        data: {
          id: "ref_123",
          charge_id: input.chargeId,
          amount_refunded: 0.29,
          reason: input.reason,
          status: "pending",
        },
      });
    }
    if (url.includes("/refunds/ref_123")) {
      return Response.json({
        status: "success",
        data: {
          id: "ref_123",
          charge_id: input.chargeId,
          amount_refunded: 0.29,
          reason: input.reason,
          status: "completed",
        },
      });
    }
    return Response.json({
      status: "success",
      meta: { page_info: { total: 1, current_page: 1, total_pages: 1 } },
      data: [
        {
          id: "ref_123",
          charge_id: input.chargeId,
          amount_refunded: 0.29,
          reason: input.reason,
          status: "pending",
          meta: { tancommerce_refund_key: marker },
          created_datetime: "2026-12-13T10:02:00.000Z",
        },
      ],
    });
  });
  const adapter = createFlutterwaveMarketplaceRefundAdapter({
    scope,
    clientId: "fixture-id",
    clientSecret: "fixture-secret",
    verifiedCurrencies: ["NGN"],
    verifiedPaymentMethods: ["card"],
    verifiedMarketplaceRefunds: true,
    assertAccount,
    assertPaymentOwnership: async () => true,
    prepareOrder: async () => ({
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
    }),
    fetch: fetcher,
  });
  return { adapter, fetcher };
}

it("keeps the account check around one refund and both readback paths", async () => {
  const assertAccount = vi.fn(async () => true);
  const { adapter, fetcher } = setup(assertAccount);
  expect(await adapter.submitOnce(input)).toMatchObject({
    status: "observed",
    refundId: "ref_123",
  });
  const post = fetcher.mock.calls.find(
    ([url, init]) => String(url).endsWith("/refunds") && init?.method === "POST",
  )?.[1];
  expect(new Headers(post?.headers).get("x-idempotency-key")).toBe(input.requestId);
  expect(JSON.parse(String(post?.body)).meta.tancommerce_refund_key).toBe(marker);
  expect(await adapter.inspect({ ...input, refundId: "ref_123" })).toMatchObject({
    status: "observed",
    providerStatus: "completed",
  });
  expect(
    await adapter.inspectByRequest({
      ...input,
      window: { from: "2026-12-13T10:00:00.000Z", to: "2026-12-13T10:05:00.000Z" },
    }),
  ).toMatchObject({ status: "observed", refundId: "ref_123" });
  expect(assertAccount).toHaveBeenCalledTimes(3);
});

it("does not request OAuth or refund data when the trusted account gate fails", async () => {
  const { adapter, fetcher } = setup(async () => false);
  expect(await adapter.submitOnce(input)).toEqual({ status: "not_started" });
  expect(await adapter.inspect({ ...input, refundId: "ref_123" })).toEqual({
    status: "unavailable",
  });
  expect(
    await adapter.inspectByRequest({
      ...input,
      window: {
        from: "2026-12-13T10:00:00.000Z",
        to: "2026-12-13T10:05:00.000Z",
      },
    }),
  ).toEqual({ status: "unresolved" });
  expect(fetcher).not.toHaveBeenCalled();
});
