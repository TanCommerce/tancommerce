import { expect, it, vi } from "vite-plus/test";
import { createPaystackHostedClient } from "../src/index.ts";

const scope = { marketplace: "shop", account: "463433", environment: "test" } as const;
const details = {
  integration: 463_433,
  managed_by_integration: 463_433,
  domain: "test",
  subaccount_code: "ACCT_seller",
  active: true,
  currency: "NGN",
  is_verified: true,
  account_number: "0123456789",
  account_name: "Private",
};
function setup(data: unknown = details) {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ status: true, data }));
  const client = createPaystackHostedClient({
    scope,
    apiKey: "sk_test_fixture",
    allowedCallbackOrigins: ["https://shop.example"],
    fetch: fetcher,
  });
  return { client, fetcher };
}

it("reads an active subaccount in the configured integration, mode and currency without returning bank data", async () => {
  const { client, fetcher } = setup();
  const result = await client.inspectSubaccount({ subaccount: "ACCT_seller", currency: "NGN" });
  expect(result).toMatchObject({ status: "active", checkedAt: expect.any(Number) });
  expect(JSON.stringify(result)).not.toContain("0123456789");
  expect(JSON.stringify(result)).not.toContain("Private");
  expect(fetcher.mock.calls[0]?.[0]).toBe("https://api.paystack.co/subaccount/ACCT_seller");
  expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ method: "GET", redirect: "error" });
});

it("accepts Paystack's exact numeric active flag while preserving verification gating", async () => {
  const verified = setup({ ...details, active: 1 });
  expect(
    await verified.client.inspectSubaccount({ subaccount: "ACCT_seller", currency: "NGN" }),
  ).toMatchObject({ status: "active", checkedAt: expect.any(Number) });

  const unverified = setup({ ...details, active: 1, is_verified: false });
  expect(
    await unverified.client.inspectSubaccount({ subaccount: "ACCT_seller", currency: "NGN" }),
  ).toMatchObject({ status: "unverified", checkedAt: expect.any(Number) });

  const inactive = setup({ ...details, active: 0 });
  expect(
    await inactive.client.inspectSubaccount({ subaccount: "ACCT_seller", currency: "NGN" }),
  ).toMatchObject({ status: "inactive", checkedAt: expect.any(Number) });
});

it("returns inactive separately and rejects wrong integration, mode, currency and account identity", async () => {
  const inactive = setup({ ...details, active: false });
  expect(
    (await inactive.client.inspectSubaccount({ subaccount: "ACCT_seller", currency: "NGN" }))
      .status,
  ).toBe("inactive");
  for (const changes of [
    { integration: 123 },
    { managed_by_integration: 123 },
    { domain: "live" },
    { currency: "USD" },
    { subaccount_code: "ACCT_other" },
    { active: "true" },
    { active: 2 },
    { is_verified: "true" },
    { integration: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    const { client } = setup({ ...details, ...changes });
    expect(await client.inspectSubaccount({ subaccount: "ACCT_seller", currency: "NGN" })).toEqual({
      status: "unavailable",
    });
  }
});

it("does not mark a Paystack subaccount active until its payout account is verified", async () => {
  const { client } = setup({ ...details, is_verified: false });
  expect(
    await client.inspectSubaccount({ subaccount: "ACCT_seller", currency: "NGN" }),
  ).toMatchObject({ status: "unverified", checkedAt: expect.any(Number) });
});

it("makes no request with a malformed destination or nonnumeric integration and redacts failures", async () => {
  const { client, fetcher } = setup();
  expect(await client.inspectSubaccount({ subaccount: "ACCT_../bad", currency: "NGN" })).toEqual({
    status: "unavailable",
  });
  expect(fetcher).not.toHaveBeenCalled();
  const other = createPaystackHostedClient({
    scope: { ...scope, account: "merchant" },
    apiKey: "sk_test_fixture",
    allowedCallbackOrigins: [],
    fetch: fetcher,
  });
  expect(await other.inspectSubaccount({ subaccount: "ACCT_seller", currency: "NGN" })).toEqual({
    status: "unavailable",
  });
  expect(fetcher).not.toHaveBeenCalled();
  fetcher.mockRejectedValue(new Error("sk_test_fixture"));
  expect(await client.inspectSubaccount({ subaccount: "ACCT_seller", currency: "NGN" })).toEqual({
    status: "unavailable",
  });
});

it("freezes the requested identity before awaiting the provider", async () => {
  const requested = { subaccount: "ACCT_seller", currency: "NGN" };
  const fetcher = vi.fn(async () => {
    requested.subaccount = "ACCT_other";
    requested.currency = "USD";
    return Response.json({
      status: true,
      data: { ...details, subaccount_code: "ACCT_other", currency: "USD" },
    });
  });
  const client = createPaystackHostedClient({
    scope,
    apiKey: "sk_test_fixture",
    allowedCallbackOrigins: [],
    fetch: fetcher,
  });
  expect(await client.inspectSubaccount(requested)).toEqual({ status: "unavailable" });
});
