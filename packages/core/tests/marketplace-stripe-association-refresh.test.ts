import { commitDocument, listAs } from "@tanstack/cms-core/server";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import {
  beginSellerOnboarding,
  completeSellerOnboarding,
  deliverStripeSellerActivationEmail,
  getStripeSellerPayoutRecipient,
  refreshStripeSellerCapability,
} from "../src/marketplace-onboarding.ts";
import { setMailAdapter } from "../src/mail.ts";
import type { MailMessage } from "../src/mail.ts";
import { getCheckoutStorage } from "../src/checkout-store.ts";
import { context } from "./checkout-fixture.ts";

const identity = {
  scope: { marketplace: "shop", account: "acct_platform", environment: "test" } as const,
  providerId: "stripe",
  sellerId: "seller-one",
  sellerSubject: "host-user-123",
  currency: "USD",
};
const proof = {
  providerAccountRef: "acct_seller",
  country: "US",
  currency: "USD",
  proofId: "authenticated-proof",
};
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
afterEach(() => {
  vi.unstubAllGlobals();
  setMailAdapter(null);
});

async function association() {
  const challenge = await beginSellerOnboarding({
    ...identity,
    actor: "staff",
    expiresInMs: 60_000,
  });
  expect(
    await completeSellerOnboarding({
      ...identity,
      token: challenge.token,
      verify: async () => proof,
    }),
  ).toMatchObject({ status: "associated" });
}
function stripe(payload: unknown = recipient, onRecipient?: () => Promise<void>) {
  const calls: Array<string> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (value: string | Request | URL) => {
      const url = new URL(
        typeof value === "string" ? value : "url" in value ? value.url : value.href,
      );
      calls.push(url.pathname);
      if (url.pathname === "/v1/account") {
        return Response.json({ id: "acct_platform", object: "account" });
      }
      await onRecipient?.();
      return Response.json(payload);
    }),
  );
  return calls;
}

it("refreshes both consistent private association records from Stripe", async () => {
  await association();
  const calls = stripe();
  expect(
    await refreshStripeSellerCapability({ ...identity, secretKey: "sk_test_fixture" }),
  ).toMatchObject({ status: "capability_active" });
  expect(calls).toContain("/v2/core/accounts/acct_seller");
  const rows = (await listAs(context, { collection: "marketplace_seller_account" })).items;
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    expect(row.doc.association).toMatchObject({
      eligibility: "capability_active",
      capabilityCheckedAt: expect.any(Number),
    });
  }
}, 20_000);

it("notifies only the current owner of a verified Stripe seller activation", async () => {
  await association();
  const rows = (await listAs(context, { collection: "marketplace_seller_account" })).items;
  const kind = z.object({ kind: z.string() });
  const seller = rows.find((row) => kind.parse(row.doc.association).kind === "seller");
  const account = rows.find((row) => kind.parse(row.doc.association).kind === "account");
  if (!seller || !account) {
    throw new Error("Expected both seller bindings.");
  }
  const send = vi
    .fn<(message: MailMessage) => Promise<{ id: string }>>()
    .mockRejectedValueOnce(new Error("temporary"))
    .mockResolvedValue({ id: "mail" });
  setMailAdapter({ send });
  const options = {
    marketplaceId: identity.scope.marketplace,
    resolveRecipient: async () => ({
      sellerSubject: identity.sellerSubject,
      email: "seller@example.test",
    }),
  };
  await deliverStripeSellerActivationEmail(seller.id, options);
  expect(send).not.toHaveBeenCalled();
  stripe();
  expect(
    await refreshStripeSellerCapability({ ...identity, secretKey: "sk_test_fixture" }),
  ).toMatchObject({ status: "capability_active" });
  await deliverStripeSellerActivationEmail(account.id, options);
  await deliverStripeSellerActivationEmail(seller.id, {
    ...options,
    resolveRecipient: async () => ({
      sellerSubject: "replacement-user",
      email: "other@example.test",
    }),
  });
  await deliverStripeSellerActivationEmail(seller.id, {
    ...options,
    marketplaceId: "another-shop",
  });
  expect(send).not.toHaveBeenCalled();
  await expect(deliverStripeSellerActivationEmail(seller.id, options)).rejects.toThrow(
    "delivery failed",
  );
  await deliverStripeSellerActivationEmail(seller.id, options);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[0]?.[0]).toMatchObject({
    to: "seller@example.test",
    subject: "Your Stripe seller account is ready",
  });
  expect(send.mock.calls[0]?.[0].text).not.toContain(proof.providerAccountRef);
  expect(send.mock.calls[0]?.[0].idempotencyKey).toBe(send.mock.calls[1]?.[0].idempotencyKey);
});

it("resolves payout access only for the same fresh active seller association", async () => {
  await association();
  stripe();
  expect(
    await refreshStripeSellerCapability({ ...identity, secretKey: "sk_test_fixture" }),
  ).toMatchObject({ status: "capability_active" });
  const read = async (
    value: {
      scope: { marketplace: string; account: string; environment: "test" | "live" };
      sellerId: string;
      sellerSubject: string;
      currency: string;
    } = identity,
  ) =>
    (await getCheckoutStorage()).transaction((transaction) =>
      getStripeSellerPayoutRecipient(transaction, {
        scope: value.scope,
        sellerId: value.sellerId,
        sellerSubject: value.sellerSubject,
        currency: value.currency,
      }),
    );

  await expect(read()).resolves.toEqual({ recipientId: "acct_seller" });
  await expect(read({ ...identity, sellerSubject: "another-host-user" })).resolves.toBeNull();
  await expect(
    read({ ...identity, scope: { ...identity.scope, account: "acct_other_platform" } }),
  ).resolves.toBeNull();
  await expect(read({ ...identity, currency: "EUR" })).resolves.toBeNull();

  stripe({
    ...recipient,
    configuration: {
      recipient: {
        applied: true,
        capabilities: { stripe_balance: { stripe_transfers: { status: "restricted" } } },
      },
    },
  });
  expect(
    await refreshStripeSellerCapability({ ...identity, secretKey: "sk_test_fixture" }),
  ).toMatchObject({ status: "restricted" });
  await expect(read()).resolves.toBeNull();
}, 20_000);

it("invalidates a previous active capability when Stripe is restricted or unavailable", async () => {
  await association();
  stripe();
  expect(
    (await refreshStripeSellerCapability({ ...identity, secretKey: "sk_test_fixture" })).status,
  ).toBe("capability_active");
  stripe({
    ...recipient,
    configuration: {
      recipient: {
        applied: true,
        capabilities: { stripe_balance: { stripe_transfers: { status: "restricted" } } },
      },
    },
  });
  expect(
    (await refreshStripeSellerCapability({ ...identity, secretKey: "sk_test_fixture" })).status,
  ).toBe("restricted");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("sk_test_fixture");
    }),
  );
  expect(
    (await refreshStripeSellerCapability({ ...identity, secretKey: "sk_test_fixture" })).status,
  ).toBe("unavailable");
  const rows = (await listAs(context, { collection: "marketplace_seller_account" })).items;
  for (const row of rows) {
    expect(row.doc.association).toMatchObject({ eligibility: "unavailable" });
  }
}, 20_000);

it("denies wrong seller identity and inconsistent account indexes without provider access", async () => {
  await association();
  const calls = stripe();
  expect(
    await refreshStripeSellerCapability({
      ...identity,
      sellerSubject: "other",
      secretKey: "sk_test_fixture",
    }),
  ).toEqual({ status: "invalid" });
  expect(calls).toHaveLength(0);
  const rows = (await listAs(context, { collection: "marketplace_seller_account" })).items;
  const account = rows.find((row) => row.id.startsWith("account-"));
  if (!account) {
    throw new Error("missing account index");
  }
  await commitDocument(
    "marketplace_seller_account",
    account.id,
    {
      ...account.doc,
      association: {
        ...z.record(z.string(), z.unknown()).parse(account.doc.association),
        sellerId: "other",
      },
    },
    { ctx: context },
  );
  expect(
    await refreshStripeSellerCapability({ ...identity, secretKey: "sk_test_fixture" }),
  ).toEqual({ status: "invalid" });
  expect(calls).toHaveLength(0);
}, 20_000);

it("does not apply a provider result after the association changes during the request", async () => {
  await association();
  const rows = (await listAs(context, { collection: "marketplace_seller_account" })).items;
  const account = rows.find((row) => row.id.startsWith("account-"));
  if (!account) {
    throw new Error("missing account index");
  }
  stripe(recipient, async () => {
    await commitDocument(
      "marketplace_seller_account",
      account.id,
      {
        ...account.doc,
        association: {
          ...z.record(z.string(), z.unknown()).parse(account.doc.association),
          sellerId: "other",
        },
      },
      { ctx: context },
    );
  });
  expect(
    await refreshStripeSellerCapability({ ...identity, secretKey: "sk_test_fixture" }),
  ).toEqual({ status: "stale" });
  const current = (await listAs(context, { collection: "marketplace_seller_account" })).items;
  expect(current.find((row) => row.id.startsWith("seller-"))?.doc.association).toMatchObject({
    eligibility: "unchecked",
  });
}, 20_000);

it("does not overwrite a newer restricted observation with an older active response", async () => {
  await association();
  let arrived: (() => void) | undefined;
  const pending = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  let release: (() => void) | undefined;
  const paused = new Promise<void>((resolve) => {
    release = resolve;
  });
  stripe(recipient, async () => {
    arrived?.();
    await paused;
  });
  const older = refreshStripeSellerCapability({ ...identity, secretKey: "sk_test_fixture" });
  await pending;
  try {
    stripe({
      ...recipient,
      configuration: {
        recipient: {
          applied: true,
          capabilities: { stripe_balance: { stripe_transfers: { status: "restricted" } } },
        },
      },
    });
    expect(
      (await refreshStripeSellerCapability({ ...identity, secretKey: "sk_test_fixture" })).status,
    ).toBe("restricted");
  } finally {
    release?.();
  }
  expect(await older).toEqual({ status: "stale" });
  const rows = (await listAs(context, { collection: "marketplace_seller_account" })).items;
  for (const row of rows) {
    expect(row.doc.association).toMatchObject({ eligibility: "restricted" });
  }
}, 20_000);
