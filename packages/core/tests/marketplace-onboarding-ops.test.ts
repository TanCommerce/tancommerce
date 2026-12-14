import { listAs, publicContext } from "@tanstack/cms-core/server";
import type { CmsOpContext } from "@tanstack/cms-core";
import { expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { createCartOps } from "../src/cart.ts";
import { marketplaceOnboardingOps } from "../src/marketplace-onboarding-ops.ts";
import {
  context,
  editor,
  grantedStaff,
  onboardingGrant,
  onboardingVerifier,
  op,
  origin,
  owner,
  staff,
} from "./checkout-fixture.ts";

const input = { sellerId: "seller-a", providerId: "stripe", currency: "USD" };
const identity = {
  scope: { marketplace: "market-a", account: "acct_platform", environment: "test" as const },
  sellerSubject: "user-a",
};
const proof = {
  providerAccountRef: "acct_seller",
  country: "US",
  currency: "USD",
  proofId: "provider-verified-proof",
};
type OnboardingRequest = typeof input & { sellerSubject?: string; account?: string };
const start = (
  token: string | undefined,
  body: OnboardingRequest = input,
  requestOrigin = origin,
) => op("tancommerceBeginSellerOnboarding", { token, input: body, method: "POST", requestOrigin });
const complete = (token: string | undefined, challenge: string, body: OnboardingRequest = input) =>
  op("tancommerceCompleteSellerOnboarding", {
    token,
    input: { ...body, token: challenge },
    method: "POST",
  });
async function begin() {
  const response = await start(grantedStaff);
  expect(response.status).toBe(200);
  return z
    .object({ result: z.object({ token: z.string().regex(/^[a-f0-9]{64}$/) }) })
    .parse(await response.json()).result.token;
}

it("requires an explicit staff grant and rejects client-supplied seller binding or cross-origin calls", async () => {
  for (const token of [undefined, owner, editor, staff]) {
    expect((await start(token)).status).not.toBe(200);
  }
  onboardingGrant.mockResolvedValue(identity);
  expect(
    (await start(grantedStaff, { ...input, sellerSubject: "attacker", account: "acct_other" }))
      .status,
  ).not.toBe(200);
  expect((await start(grantedStaff, input, "https://evil.example")).status).not.toBe(200);
  expect(
    (await listAs(context, { collection: "marketplace_onboarding_challenge" })).items,
  ).toHaveLength(0);
}, 20_000);

it("binds and consumes the challenge with a trusted verifier and rechecked staff grant", async () => {
  onboardingGrant.mockImplementation(async ({ session }) =>
    session.user?.id === "grantedStaff" ? identity : null,
  );
  onboardingVerifier.mockResolvedValue(proof);
  const token = await begin();
  const result = await complete(grantedStaff, token);
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({
    result: { status: "associated", sellerId: "seller-a" },
  });
  expect(onboardingVerifier).toHaveBeenCalledOnce();
  expect((await complete(grantedStaff, token)).status).not.toBe(200);
  expect((await listAs(context, { collection: "marketplace_seller_account" })).items).toHaveLength(
    2,
  );
}, 20_000);

it("rejects a different staff actor and a grant revoked while provider verification is in flight", async () => {
  onboardingGrant.mockResolvedValue(identity);
  const token = await begin();
  expect((await complete(staff, token)).status).not.toBe(200);
  expect(onboardingVerifier).not.toHaveBeenCalled();
  onboardingVerifier.mockImplementation(async () => {
    onboardingGrant.mockResolvedValue(null);
    return proof;
  });
  expect((await complete(grantedStaff, token)).status).not.toBe(200);
  expect((await listAs(context, { collection: "marketplace_seller_account" })).items).toHaveLength(
    0,
  );
}, 20_000);

it("does not associate a swapped seller, changed account, or verifier failure", async () => {
  onboardingGrant.mockResolvedValue(identity);
  const token = await begin();
  expect((await complete(grantedStaff, token, { ...input, sellerId: "seller-b" })).status).not.toBe(
    200,
  );
  onboardingGrant.mockResolvedValue({
    ...identity,
    scope: { ...identity.scope, account: "acct_other" },
  });
  expect((await complete(grantedStaff, token)).status).not.toBe(200);
  onboardingGrant.mockResolvedValue(identity);
  onboardingVerifier.mockRejectedValue(new Error("secret-not-for-client"));
  const failed = await complete(grantedStaff, token);
  expect(failed.status).not.toBe(200);
  expect(await failed.text()).not.toContain("secret-not-for-client");
  expect((await listAs(context, { collection: "marketplace_seller_account" })).items).toHaveLength(
    0,
  );
}, 20_000);

it("does not consume a challenge that expires during the final grant check", async () => {
  onboardingGrant.mockResolvedValue(identity);
  onboardingVerifier.mockResolvedValue(proof);
  const token = await begin();
  const initial = Date.now();
  const clock = vi.spyOn(Date, "now");
  let checks = 0;
  onboardingGrant.mockImplementation(async () => {
    checks++;
    if (checks === 2) {
      clock.mockReturnValue(initial + 600_001);
    }
    return identity;
  });
  try {
    expect((await complete(grantedStaff, token)).status).not.toBe(200);
    expect(
      (await listAs(context, { collection: "marketplace_seller_account" })).items,
    ).toHaveLength(0);
  } finally {
    clock.mockRestore();
  }
}, 20_000);

it("is absent without configuration and rejects agent and API-key actors", async () => {
  expect(
    createCartOps("tancommerce", () => null, true).some(
      (operation) => operation.name === "tancommerceBeginSellerOnboarding",
    ),
  ).toBe(false);
  const operations = marketplaceOnboardingOps({
    authorizeAndResolve: onboardingGrant,
    verify: onboardingVerifier,
  });
  const ctx: CmsOpContext = {
    actor: "mcp",
    request: new Request(origin),
    access: publicContext(),
    session: {
      isAuthenticated: true,
      isAdmin: true,
      role: "admin",
      user: { id: "admin" },
      permissions: [],
    },
  };
  await expect(operations[0].run(input, ctx)).rejects.toThrow("access");
  const apiKeyContext = {
    ...ctx,
    actor: "api" as const,
    session: { ...ctx.session, scope: { apiKeyId: "key" } },
  };
  await expect(operations[0].run(input, apiKeyContext)).rejects.toThrow("access");
});
