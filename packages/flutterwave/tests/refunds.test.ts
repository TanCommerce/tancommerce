import { createHash } from "node:crypto";
import { expect, it, vi } from "vite-plus/test";
import { createFlutterwaveRefundClient } from "../src/index.ts";

const scope = { marketplace: "shop", account: "merchant", environment: "test" } as const;
const refund = {
  chargeId: "chg_123",
  amount: { amount: 29, currency: "NGN" },
  reason: "requested_by_customer" as const,
  requestId: "refund-1234567890",
};
const data = {
  status: "success",
  data: {
    id: "ref_123",
    charge_id: "chg_123",
    amount_refunded: 0.29,
    reason: "requested_by_customer",
    status: "pending",
  },
};

function setup(
  refundResponse: (url: string) => Response | Promise<Response> = () => Response.json(data),
) {
  const fetcher = vi.fn<typeof fetch>(async (value) => {
    const url = String(value);
    if (url === "https://idp.flutterwave.com/realms/flutterwave/protocol/openid-connect/token") {
      return Response.json({
        access_token: "fixture-token",
        token_type: "Bearer",
        expires_in: 600,
      });
    }
    return refundResponse(url);
  });
  const client = createFlutterwaveRefundClient({
    scope,
    clientId: "fixture-id",
    clientSecret: "fixture-secret",
    fetch: fetcher,
  });
  return { client, fetcher };
}

it("submits one v4 refund with exact decimal money and stable request identity", async () => {
  const { client, fetcher } = setup();
  expect(await client.submitOnce(refund)).toEqual({
    status: "observed",
    refundId: "ref_123",
    providerStatus: "pending",
  });
  const [url, init] = fetcher.mock.calls[1];
  expect(url).toBe("https://developersandbox-api.flutterwave.com/refunds");
  expect(init?.method).toBe("POST");
  expect(init?.redirect).toBe("error");
  expect(new Headers(init?.headers).get("x-idempotency-key")).toBe(refund.requestId);
  expect(String(init?.body)).toContain('"amount":0.29');
  expect(JSON.parse(String(init?.body))).toMatchObject({
    charge_id: "chg_123",
    reason: "requested_by_customer",
    meta: {
      tancommerce_refund_key: createHash("sha256")
        .update(JSON.stringify(["tancommerce/flutterwave/refund/v1", refund.requestId]))
        .digest("hex"),
    },
  });
});

it("treats a lost response or unrepresentable provider amount as unknown without retry", async () => {
  for (const send of [
    async () => {
      throw new Error("fixture-secret");
    },
    () =>
      new Response(
        '{"status":"success","data":{"id":"ref_123","charge_id":"chg_123","amount_refunded":0.29000000000000001,"reason":"requested_by_customer","status":"pending"}}',
        { headers: { "content-type": "application/json" } },
      ),
    () => Response.json({ ...data, data: { ...data.data, charge_id: "chg_other" } }),
  ]) {
    const { client, fetcher } = setup(send);
    expect(await client.submitOnce(refund)).toEqual({ status: "unknown" });
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith("/refunds"))).toHaveLength(1);
  }
});

it("retrieves the original refund without promoting provider status to a final outcome", async () => {
  const { client, fetcher } = setup(() =>
    Response.json({ ...data, data: { ...data.data, status: "completed" } }),
  );
  expect(await client.inspect({ ...refund, refundId: "ref_123" })).toEqual({
    status: "observed",
    refundId: "ref_123",
    providerStatus: "completed",
  });
  expect(fetcher.mock.calls[1]?.[0]).toBe(
    "https://developersandbox-api.flutterwave.com/refunds/ref_123",
  );
  expect(fetcher.mock.calls[1]?.[1]?.method).toBe("GET");
});

it("finds exactly one uncertain refund by its marker inside the persisted time window", async () => {
  const marker = createHash("sha256")
    .update(JSON.stringify(["tancommerce/flutterwave/refund/v1", refund.requestId]))
    .digest("hex");
  const window = {
    from: "2026-12-13T10:00:00.000Z",
    to: "2026-12-13T10:05:00.000Z",
  };
  const found = setup((url) => {
    expect(url).toContain("/refunds?page=1&size=100&from=");
    return Response.json({
      status: "success",
      meta: { page_info: { total: 1, current_page: 1, total_pages: 1 } },
      data: [
        {
          ...data.data,
          meta: { tancommerce_refund_key: marker },
          created_datetime: "2026-12-13T10:02:00.000Z",
        },
      ],
    });
  });
  expect(await found.client.inspectByRequest({ ...refund, window })).toEqual({
    status: "observed",
    refundId: "ref_123",
    providerStatus: "pending",
  });
  const [url, init] = found.fetcher.mock.calls[1] ?? [];
  expect(String(url)).toContain("from=2026-12-13T10%3A00%3A00.000Z");
  expect(String(url)).toContain("to=2026-12-13T10%3A05%3A00.000Z");
  expect(new Headers(init?.headers).get("x-trace-id")).toMatch(/^tcflw-refund-read-/);
  expect(init?.method).toBe("GET");
});

it("keeps absent, duplicated, out-of-window, unmarked and mismatched refunds unresolved", async () => {
  const marker = createHash("sha256")
    .update(JSON.stringify(["tancommerce/flutterwave/refund/v1", refund.requestId]))
    .digest("hex");
  const window = {
    from: "2026-12-13T10:00:00.000Z",
    to: "2026-12-13T10:05:00.000Z",
  };
  const candidate = {
    ...data.data,
    meta: { tancommerce_refund_key: marker },
    created_datetime: "2026-12-13T10:02:00.000Z",
  };
  const fixtures = [
    [],
    [candidate, candidate],
    [{ ...candidate, created_datetime: "2026-12-13T10:06:00.000Z" }],
    [{ ...candidate, meta: {} }],
    [{ ...candidate, charge_id: "chg_other" }],
  ];
  for (const items of fixtures) {
    const { client } = setup(() =>
      Response.json({
        status: "success",
        meta: {
          page_info: { total: items.length, current_page: 1, total_pages: items.length ? 1 : 0 },
        },
        data: items,
      }),
    );
    expect(await client.inspectByRequest({ ...refund, window })).toEqual({
      status: "unresolved",
    });
  }
});

it("rejects unsafe inputs before token or refund requests", async () => {
  const { client, fetcher } = setup();
  for (const invalid of [
    { ...refund, amount: { amount: 1.5, currency: "NGN" } },
    { ...refund, amount: { amount: 0, currency: "NGN" } },
    { ...refund, amount: { amount: 100_000_000, currency: "NGN" } },
    { ...refund, amount: { amount: 29, currency: "JPY" } },
    { ...refund, chargeId: "../unsafe" },
    { ...refund, requestId: "short" },
  ]) {
    expect(await client.submitOnce(invalid)).toEqual({ status: "not_started" });
  }
  expect(fetcher).not.toHaveBeenCalled();
});

it("uses live API only for live configuration and redacts token failures", async () => {
  const fetcher = vi.fn<typeof fetch>(async (value) =>
    String(value) === "https://idp.flutterwave.com/realms/flutterwave/protocol/openid-connect/token"
      ? Response.json({ access_token: "fixture-token", token_type: "Bearer", expires_in: 600 })
      : Response.json(data),
  );
  const live = createFlutterwaveRefundClient({
    scope: { ...scope, environment: "live" },
    clientId: "id",
    clientSecret: "secret",
    fetch: fetcher,
  });
  expect((await live.submitOnce(refund)).status).toBe("observed");
  expect(fetcher.mock.calls[1]?.[0]).toBe("https://f4bexperience.flutterwave.com/refunds");
  const failed = setup();
  failed.fetcher.mockRejectedValueOnce(new Error("fixture-secret"));
  expect(await failed.client.submitOnce(refund)).toEqual({ status: "not_started" });
  expect(failed.fetcher).toHaveBeenCalledOnce();
});

it("freezes refund identity and amount before awaiting authentication", async () => {
  const mutable = { ...refund, amount: { ...refund.amount } };
  const fetcher = vi.fn<typeof fetch>(async (value) => {
    if (
      String(value) ===
      "https://idp.flutterwave.com/realms/flutterwave/protocol/openid-connect/token"
    ) {
      mutable.chargeId = "chg_other";
      mutable.amount.amount = 1;
      mutable.requestId = "refund-altered-123";
      return Response.json({
        access_token: "fixture-token",
        token_type: "Bearer",
        expires_in: 600,
      });
    }
    return Response.json(data);
  });
  const client = createFlutterwaveRefundClient({
    scope,
    clientId: "id",
    clientSecret: "secret",
    fetch: fetcher,
  });
  expect(await client.submitOnce(mutable)).toEqual({
    status: "observed",
    refundId: "ref_123",
    providerStatus: "pending",
  });
  const init = fetcher.mock.calls[1]?.[1];
  expect(String(init?.body)).toContain('"amount":0.29');
  expect(String(init?.body)).toContain('"charge_id":"chg_123"');
  expect(new Headers(init?.headers).get("x-idempotency-key")).toBe(refund.requestId);
});
