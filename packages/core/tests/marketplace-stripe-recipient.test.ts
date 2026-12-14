import { afterEach, expect, it, vi } from "vite-plus/test";
import { inspectStripeRecipient } from "../src/payment-provider/index.ts";

const scope = { marketplace: "shop", account: "acct_platform", environment: "test" } as const;
const recipient = {
  id: "acct_seller",
  object: "v2.core.account",
  livemode: false,
  closed: false,
  applied_configurations: ["recipient"],
  identity: { country: "US" },
  defaults: { currency: "usd" },
  configuration: {
    recipient: {
      applied: true,
      capabilities: { stripe_balance: { stripe_transfers: { status: "active" } } },
    },
  },
};

afterEach(() => vi.unstubAllGlobals());

it("checks the platform and the v2 recipient transfer capability without exposing account details", async () => {
  const urls: Array<string> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | Request | URL) => {
      const url = new URL(
        typeof input === "string" ? input : "url" in input ? input.url : input.href,
      );
      urls.push(url.toString());
      return Response.json(
        url.pathname === "/v1/account" ? { id: "acct_platform", object: "account" } : recipient,
      );
    }),
  );
  const result = await inspectStripeRecipient({
    scope,
    secretKey: "sk_test_fixture",
    recipientId: "acct_seller",
    country: "US",
    currency: "USD",
  });
  expect(result).toMatchObject({
    status: "capability_active",
    recipientId: "acct_seller",
    country: "US",
    currency: "USD",
  });
  expect(
    urls.some(
      (url) =>
        url.includes("/v2/core/accounts/acct_seller") && url.includes("configuration.recipient"),
    ),
  ).toBe(true);
  expect(JSON.stringify(result)).not.toContain("sk_test_fixture");
});

it("fails closed for wrong accounts, environments, missing or restricted capabilities", async () => {
  let platform = "acct_platform";
  let payload = JSON.stringify(recipient);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | Request | URL) => {
      const url = new URL(
        typeof input === "string" ? input : "url" in input ? input.url : input.href,
      );
      return url.pathname === "/v1/account"
        ? Response.json({ id: platform, object: "account" })
        : new Response(payload, { headers: { "content-type": "application/json" } });
    }),
  );
  const input = {
    scope,
    secretKey: "sk_test_fixture",
    recipientId: "acct_seller",
    country: "US",
    currency: "USD",
  };
  platform = "acct_other";
  expect((await inspectStripeRecipient(input)).status).toBe("unavailable");
  platform = "acct_platform";
  for (const value of [
    { ...recipient, livemode: true },
    { ...recipient, id: "acct_other" },
    { ...recipient, closed: true },
    { ...recipient, configuration: {} },
    { ...recipient, defaults: { currency: "eur" } },
  ]) {
    payload = JSON.stringify(value);
    expect((await inspectStripeRecipient(input)).status).not.toBe("capability_active");
  }
  payload = JSON.stringify({
    ...recipient,
    configuration: {
      recipient: {
        applied: true,
        capabilities: { stripe_balance: { stripe_transfers: { status: "restricted" } } },
      },
    },
  });
  expect((await inspectStripeRecipient(input)).status).toBe("restricted");
  expect((await inspectStripeRecipient({ ...input, secretKey: "sk_live_wrong" })).status).toBe(
    "unavailable",
  );
  expect((await inspectStripeRecipient({ ...input, recipientId: "acct_platform" })).status).toBe(
    "unavailable",
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("secret sk_test_fixture");
    }),
  );
  const failure = await inspectStripeRecipient(input);
  expect(failure).toEqual({ status: "unavailable" });
  expect(JSON.stringify(failure)).not.toContain("sk_test_fixture");
});
