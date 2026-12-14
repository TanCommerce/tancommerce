import { afterEach, expect, it, vi } from "vite-plus/test";
import { createStripeOnboardingLinkOnce } from "../src/payment-provider/stripe-onboarding-link.ts";

const token = "a".repeat(64);
const input = {
  scope: { marketplace: "shop", account: "acct_platform", environment: "test" } as const,
  secretKey: "sk_test_fixture",
  recipientId: "acct_seller",
  token,
  linkRequestId: "11111111-1111-4111-8111-111111111111",
  returnUrl: `https://shop.example/connect/return?state=${token}`,
  refreshUrl: `https://shop.example/connect/refresh?state=${token}`,
  allowedOrigins: ["https://shop.example"],
};
const recipient = {
  id: "acct_seller",
  object: "v2.core.account",
  livemode: false,
  closed: false,
  applied_configurations: ["recipient"],
};
const link = {
  object: "v2.core.account_link",
  account: "acct_seller",
  livemode: false,
  created: new Date().toISOString(),
  expires_at: new Date(Date.now() + 600_000).toISOString(),
  url: "https://accounts.stripe.com/r/acct_seller#alu_test_fixture",
  use_case: {
    type: "account_onboarding",
    account_onboarding: { return_url: input.returnUrl, refresh_url: input.refreshUrl },
  },
};
afterEach(() => vi.unstubAllGlobals());

function stub(
  options: { platform?: string; account?: unknown; link?: unknown; fail?: boolean } = {},
) {
  const calls: Array<{ url: URL; method: string; body: string; idempotency: string | null }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (value: string | Request | URL, init?: RequestInit) => {
      const url = new URL(
        typeof value === "string" ? value : "url" in value ? value.url : value.href,
      );
      const method = init?.method ?? "GET";
      calls.push({
        url,
        method,
        body: typeof init?.body === "string" ? init.body : "",
        idempotency: new Headers(init?.headers).get("idempotency-key"),
      });
      if (url.pathname === "/v1/account") {
        return Response.json({ id: options.platform ?? "acct_platform", object: "account" });
      }
      if (url.pathname === "/v2/core/accounts/acct_seller") {
        return Response.json(options.account ?? recipient);
      }
      if (url.pathname === "/v2/core/account_links" && method === "POST") {
        if (options.fail) {
          throw new Error("sk_test_fixture");
        }
        return Response.json(options.link ?? link);
      }
      return new Response(null, { status: 404 });
    }),
  );
  return calls;
}

it("uses a distinct durable request identity for a newly authorized refresh", async () => {
  const firstCalls = stub();
  expect((await createStripeOnboardingLinkOnce(input)).status).toBe("created");
  const secondCalls = stub();
  expect(
    (
      await createStripeOnboardingLinkOnce({
        ...input,
        linkRequestId: "22222222-2222-4222-8222-222222222222",
      })
    ).status,
  ).toBe("created");
  const first = firstCalls.find((call) => call.method === "POST")?.idempotency;
  const second = secondCalls.find((call) => call.method === "POST")?.idempotency;
  expect(first).toMatch(/^stripe-onboarding-[a-f0-9]{64}$/);
  expect(second).toMatch(/^stripe-onboarding-[a-f0-9]{64}$/);
  expect(first).not.toBe(second);
  expect(first).not.toContain(token);
});

it("creates one provider-hosted link for the selected account and protected return URLs", async () => {
  const calls = stub();
  expect(await createStripeOnboardingLinkOnce(input)).toEqual({
    status: "created",
    url: link.url,
    expiresAt: Date.parse(link.expires_at),
  });
  const posts = calls.filter((call) => call.method === "POST");
  expect(posts).toHaveLength(1);
  expect(JSON.parse(posts[0]?.body ?? "{}")).toMatchObject({
    account: "acct_seller",
    use_case: {
      type: "account_onboarding",
      account_onboarding: { return_url: input.returnUrl, refresh_url: input.refreshUrl },
    },
  });
});

it("rejects untrusted return origins, altered state, platform mismatch and ambiguous accounts before link creation", async () => {
  for (const value of [
    { ...input, returnUrl: `https://attacker.example/?state=${token}` },
    { ...input, refreshUrl: "https://shop.example/refresh?state=wrong" },
    { ...input, returnUrl: `https://shop.example/return?state=${token}&state=${token}` },
  ]) {
    const calls = stub();
    expect(await createStripeOnboardingLinkOnce(value)).toEqual({ status: "not_started" });
    expect(calls).toHaveLength(0);
  }
  for (const options of [
    { platform: "acct_wrong" },
    { account: { ...recipient, livemode: true } },
    { account: { ...recipient, applied_configurations: ["recipient", "merchant"] } },
  ]) {
    const calls = stub(options);
    expect(await createStripeOnboardingLinkOnce(input)).toEqual({ status: "not_started" });
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(0);
  }
});

it("treats lost, expired or substituted provider responses as unresolved", async () => {
  for (const options of [
    { fail: true },
    { link: { ...link, account: "acct_other" } },
    { link: { ...link, url: "https://attacker.example/" } },
    { link: { ...link, expires_at: "2020-01-01T00:00:00Z" } },
    {
      link: {
        ...link,
        use_case: {
          type: "account_onboarding",
          account_onboarding: {
            return_url: "https://attacker.example",
            refresh_url: input.refreshUrl,
          },
        },
      },
    },
  ]) {
    const calls = stub(options);
    expect(await createStripeOnboardingLinkOnce(input)).toEqual({ status: "unknown" });
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
  }
});
