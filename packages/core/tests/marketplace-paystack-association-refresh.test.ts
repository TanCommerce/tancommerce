import { listAs } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import {
  beginSellerOnboarding,
  completeSellerOnboarding,
  refreshPaystackSellerCapability,
} from "../src/marketplace-onboarding.ts";
import { context } from "./checkout-fixture.ts";
import { createPaystackHostedProvider } from "../../paystack/src/index.ts";
import { refreshPaystackMarketplaceSellerCapability } from "../src/index.ts";

const identity = {
  scope: { marketplace: "shop", account: "463433", environment: "test" } as const,
  providerId: "paystack",
  sellerId: "seller-a",
  sellerSubject: "host-a",
  currency: "NGN",
};

it("refreshes only the provider-authenticated, seller-bound Paystack subaccount", async () => {
  const challenge = await beginSellerOnboarding({
    ...identity,
    actor: "staff",
    expiresInMs: 60_000,
  });
  expect(
    await completeSellerOnboarding({
      ...identity,
      token: challenge.token,
      verify: async () => ({
        providerAccountRef: "ACCT_seller",
        country: "NG",
        currency: "NGN",
        proofId: "provider-proof",
      }),
    }),
  ).toMatchObject({ status: "associated" });
  const inspect = vi.fn(
    async (): Promise<{ status: "active" | "inactive" | "unverified" | "unavailable" }> => ({
      status: "active",
    }),
  );
  expect(await refreshPaystackSellerCapability({ ...identity, inspect })).toMatchObject({
    status: "capability_active",
  });
  expect(inspect).toHaveBeenCalledWith({
    scope: identity.scope,
    subaccount: "ACCT_seller",
    currency: "NGN",
  });
  const rows = (await listAs(context, { collection: "marketplace_seller_account" })).items;
  expect(rows).toHaveLength(2);
  expect(
    rows.every((row) =>
      JSON.stringify(row.doc.association).includes('"eligibility":"capability_active"'),
    ),
  ).toBe(true);
  expect(
    await refreshPaystackSellerCapability({ ...identity, sellerSubject: "other", inspect }),
  ).toEqual({ status: "invalid" });
  expect(inspect).toHaveBeenCalledTimes(1);
  inspect.mockResolvedValue({ status: "inactive" });
  expect(await refreshPaystackSellerCapability({ ...identity, inspect })).toMatchObject({
    status: "restricted",
  });
  inspect.mockResolvedValue({ status: "unverified" });
  expect(await refreshPaystackSellerCapability({ ...identity, inspect })).toMatchObject({
    status: "restricted",
  });
  inspect.mockResolvedValue({ status: "active" });
  inspect.mockRejectedValue(new Error("provider secret"));
  const unavailable = await refreshPaystackSellerCapability({ ...identity, inspect });
  expect(unavailable).toMatchObject({ status: "unavailable" });
  expect(JSON.stringify(unavailable)).not.toContain("provider secret");
});

it("connects the trusted host worker to Paystack's account-scoped subaccount check", async () => {
  const challenge = await beginSellerOnboarding({
    ...identity,
    actor: "staff",
    expiresInMs: 60_000,
  });
  await completeSellerOnboarding({
    ...identity,
    token: challenge.token,
    verify: async () => ({
      providerAccountRef: "ACCT_seller",
      country: "NG",
      currency: "NGN",
      proofId: "provider-proof",
    }),
  });
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({
      status: true,
      data: {
        integration: 463_433,
        managed_by_integration: 463_433,
        domain: "test",
        subaccount_code: "ACCT_seller",
        active: true,
        is_verified: true,
        currency: "NGN",
        account_number: "sensitive",
      },
    }),
  );
  const paystack = createPaystackHostedProvider({
    scope: identity.scope,
    apiKey: "sk_test_fixture",
    allowedCallbackOrigins: ["https://shop.example"],
    webhook: { scheme: "current" },
    verifiedCurrencies: ["NGN"],
    assertAccount: async () => true,
    fetch: fetcher,
  });
  const result = await refreshPaystackMarketplaceSellerCapability({
    scope: identity.scope,
    sellerId: identity.sellerId,
    sellerSubject: identity.sellerSubject,
    currency: identity.currency,
    inspect: paystack.inspectSellerCapability,
  });
  expect(result).toMatchObject({ status: "capability_active" });
  expect(JSON.stringify(result)).not.toContain("sensitive");
  expect(fetcher).toHaveBeenCalledOnce();
});
