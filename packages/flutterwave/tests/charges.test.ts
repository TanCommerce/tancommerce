import { expect, it, vi } from "vite-plus/test";
import { createFlutterwaveChargeClient } from "../src/index.ts";

const scope = { marketplace: "shop", account: "merchant", environment: "test" } as const;
const expected = {
  chargeId: "chg_123",
  reference: "order-123456",
  amount: { amount: 29, currency: "NGN" },
};
const data = {
  status: "success",
  data: {
    id: "chg_123",
    reference: "order-123456",
    amount: 0.29,
    currency: "NGN",
    status: "succeeded",
    refunded: false,
  },
};
function setup(responder: () => Response | Promise<Response> = () => Response.json(data)) {
  const fetcher = vi.fn<typeof fetch>(async (url) =>
    String(url) === "https://idp.flutterwave.com/realms/flutterwave/protocol/openid-connect/token"
      ? Response.json({ access_token: "token-fixture", token_type: "Bearer", expires_in: 600 })
      : responder(),
  );
  const client = createFlutterwaveChargeClient({
    scope,
    clientId: "fixture-id",
    clientSecret: "fixture-secret",
    fetch: fetcher,
  });
  return { client, fetcher };
}
it("reads a matching v4 charge without promoting its observation to verified settlement", async () => {
  const { client, fetcher } = setup();
  expect(await client.inspect(expected)).toEqual({
    status: "observed",
    chargeId: "chg_123",
    providerStatus: "succeeded",
    refunded: false,
  });
  expect(fetcher.mock.calls[1]?.[0]).toBe(
    "https://developersandbox-api.flutterwave.com/charges/chg_123",
  );
  expect(fetcher.mock.calls[1]?.[1]?.method).toBe("GET");
  expect(fetcher.mock.calls[1]?.[1]?.redirect).toBe("error");
});
it("requires the exact identity, decimal amount, currency and documented charge state", async () => {
  for (const changed of [
    { id: "chg_other" },
    { reference: "order-other" },
    { amount: 0.3 },
    { currency: "USD" },
    { status: "unexpected" },
    { refunded: "false" },
  ]) {
    const { client } = setup(() => Response.json({ ...data, data: { ...data.data, ...changed } }));
    expect(await client.inspect(expected)).toEqual({ status: "unresolved" });
  }
  const { client } = setup(
    () =>
      new Response(
        '{"status":"success","data":{"id":"chg_123","reference":"order-123456","amount":0.29000000000000001,"currency":"NGN","status":"succeeded","refunded":false}}',
      ),
  );
  expect(await client.inspect(expected)).toEqual({ status: "unresolved" });
});
it("redacts transport failures and rejects invalid input before authentication", async () => {
  const { client, fetcher } = setup(() => {
    throw new Error("fixture-secret");
  });
  expect(await client.inspect(expected)).toEqual({ status: "unresolved" });
  const invalid = setup();
  for (const value of [
    { ...expected, chargeId: "../bad" },
    { ...expected, reference: "bad_ref" },
    { ...expected, amount: { amount: 0, currency: "NGN" } },
    { ...expected, amount: { amount: 1, currency: "JPY" } },
  ]) {
    expect(await invalid.client.inspect(value)).toEqual({ status: "unresolved" });
  }
  expect(invalid.fetcher).not.toHaveBeenCalled();
  expect(fetcher).toHaveBeenCalledTimes(2);
});
it("freezes expected money and reference while authentication is in flight", async () => {
  const mutable = { ...expected, amount: { ...expected.amount } };
  const fetcher = vi.fn<typeof fetch>(async (url) => {
    if (
      String(url) === "https://idp.flutterwave.com/realms/flutterwave/protocol/openid-connect/token"
    ) {
      mutable.reference = "other-reference";
      mutable.chargeId = "chg_other";
      mutable.amount.amount = 1;
      return Response.json({
        access_token: "token-fixture",
        token_type: "Bearer",
        expires_in: 600,
      });
    }
    return Response.json(data);
  });
  const client = createFlutterwaveChargeClient({
    scope,
    clientId: "id",
    clientSecret: "secret",
    fetch: fetcher,
  });
  expect((await client.inspect(mutable)).status).toBe("observed");
});

it("selects the live endpoint only for a live scoped client and preserves pending status", async () => {
  const fetcher = vi.fn<typeof fetch>(async (url) =>
    String(url) === "https://idp.flutterwave.com/realms/flutterwave/protocol/openid-connect/token"
      ? Response.json({ access_token: "token-fixture", token_type: "Bearer", expires_in: 600 })
      : Response.json({ ...data, data: { ...data.data, status: "pending" } }),
  );
  const client = createFlutterwaveChargeClient({
    scope: { ...scope, environment: "live" },
    clientId: "id",
    clientSecret: "secret",
    fetch: fetcher,
  });
  expect(await client.inspect(expected)).toMatchObject({
    status: "observed",
    providerStatus: "pending",
  });
  expect(fetcher.mock.calls[1]?.[0]).toBe("https://f4bexperience.flutterwave.com/charges/chg_123");
});

it("preserves failed, voided and refunded observations without treating them as payments", async () => {
  for (const providerStatus of ["failed", "voided", "succeeded"]) {
    const { client } = setup(() =>
      Response.json({ ...data, data: { ...data.data, status: providerStatus, refunded: true } }),
    );
    expect(await client.inspect(expected)).toEqual({
      status: "observed",
      chargeId: expected.chargeId,
      providerStatus,
      refunded: true,
    });
  }
});

it("finds an unknown charge ID by its original reference and independently retrieves it", async () => {
  const fetcher = vi.fn<typeof fetch>(async (value) => {
    const url = new URL(String(value));
    if (url.hostname === "idp.flutterwave.com") {
      return Response.json({
        access_token: "token-fixture",
        token_type: "Bearer",
        expires_in: 600,
      });
    }
    if (url.pathname === "/charges") {
      return Response.json({
        status: "success",
        meta: { page_info: { total: 1, current_page: 1, total_pages: 1 } },
        data: [data.data],
      });
    }
    return Response.json(data);
  });
  const client = createFlutterwaveChargeClient({
    scope,
    clientId: "id",
    clientSecret: "secret",
    fetch: fetcher,
  });
  expect(
    await client.findByReference({ reference: expected.reference, amount: expected.amount }),
  ).toEqual({
    status: "observed",
    chargeId: "chg_123",
    providerStatus: "succeeded",
    refunded: false,
  });
  const listUrl = new URL(String(fetcher.mock.calls[1]?.[0]));
  expect(listUrl.pathname).toBe("/charges");
  expect(listUrl.searchParams.get("reference")).toBe(expected.reference);
  expect(String(fetcher.mock.calls[2]?.[0])).toBe(
    "https://developersandbox-api.flutterwave.com/charges/chg_123",
  );
});

it("keeps absent, duplicate, inconsistent or incompletely paginated reference lookup unresolved", async () => {
  for (const result of [
    { data: [], meta: { page_info: { total: 0, current_page: 1, total_pages: 0 } } },
    {
      data: [data.data, data.data],
      meta: { page_info: { total: 2, current_page: 1, total_pages: 1 } },
    },
    { data: [data.data], meta: { page_info: { total: 1, current_page: 1, total_pages: 2 } } },
    {
      data: [{ ...data.data, reference: "other-ref" }],
      meta: { page_info: { total: 1, current_page: 1, total_pages: 1 } },
    },
  ]) {
    const { client, fetcher } = setup(() => Response.json({ status: "success", ...result }));
    expect(
      await client.findByReference({ reference: expected.reference, amount: expected.amount }),
    ).toEqual({ status: "unresolved" });
    expect(fetcher).toHaveBeenCalledTimes(2);
  }
  const malformed = setup(
    () =>
      new Response(
        '{"status":"success","meta":{"page_info":{"total":1.0000000000000001,"current_page":1,"total_pages":1}},"data":[{"id":"chg_123","reference":"order-123456","amount":0.29,"currency":"NGN","status":"succeeded","refunded":false}]}',
      ),
  );
  expect(
    await malformed.client.findByReference({
      reference: expected.reference,
      amount: expected.amount,
    }),
  ).toEqual({ status: "unresolved" });
});

it("rejects a changed charge when the list and independent read disagree", async () => {
  const fetcher = vi.fn<typeof fetch>(async (value) => {
    const url = new URL(String(value));
    if (url.hostname === "idp.flutterwave.com") {
      return Response.json({
        access_token: "token-fixture",
        token_type: "Bearer",
        expires_in: 600,
      });
    }
    if (url.pathname === "/charges") {
      return Response.json({
        status: "success",
        meta: { page_info: { total: 1, current_page: 1, total_pages: 1 } },
        data: [data.data],
      });
    }
    return Response.json({ ...data, data: { ...data.data, status: "failed" } });
  });
  const client = createFlutterwaveChargeClient({
    scope,
    clientId: "id",
    clientSecret: "secret",
    fetch: fetcher,
  });
  expect(
    await client.findByReference({ reference: expected.reference, amount: expected.amount }),
  ).toEqual({ status: "unresolved" });
});
