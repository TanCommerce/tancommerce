import { getStorage, listAs } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { expect, it, vi } from "vite-plus/test";
import { beginSellerOnboarding, completeSellerOnboarding } from "../src/marketplace-onboarding.ts";
import { context, op, owner, staff } from "./checkout-fixture.ts";

const scope = { marketplace: "market-one", account: "acct_platform", environment: "test" } as const;
const identity = {
  scope,
  providerId: "stripe",
  sellerId: "seller-one",
  sellerSubject: "host-user-123",
  currency: "USD",
};
const evidence = {
  providerAccountRef: "acct_seller",
  country: "US",
  currency: "USD",
  proofId: "provider-proof-1",
};

it("consumes a seller-bound challenge once after trusted provider verification", async () => {
  const challenge = await beginSellerOnboarding({
    ...identity,
    actor: "staff-1",
    expiresInMs: 60_000,
  });
  const verify = vi.fn(async () => evidence);
  const result = await completeSellerOnboarding({ ...identity, token: challenge.token, verify });
  expect(result).toMatchObject({
    status: "associated",
    sellerId: identity.sellerId,
    eligibility: "unchecked",
  });
  expect(verify).toHaveBeenCalledOnce();
  expect(await completeSellerOnboarding({ ...identity, token: challenge.token, verify })).toEqual({
    status: "invalid",
  });
  const challenges = (await listAs(context, { collection: "marketplace_onboarding_challenge" }))
    .items;
  const accounts = (await listAs(context, { collection: "marketplace_seller_account" })).items;
  expect(challenges).toHaveLength(1);
  expect(accounts).toHaveLength(2);
  expect(JSON.stringify([...challenges, ...accounts])).not.toContain(challenge.token);
  expect(JSON.stringify([...challenges, ...accounts])).not.toContain(identity.sellerSubject);
  for (const token of [undefined, owner, staff]) {
    expect(
      await (
        await op("get", {
          token,
          input: { collection: "marketplace_onboarding_challenge", id: challenges[0]?.id },
        })
      ).json(),
    ).toEqual({ result: null });
    expect(
      await (
        await op("get", {
          token,
          input: { collection: "marketplace_seller_account", id: accounts[0]?.id },
        })
      ).json(),
    ).toEqual({ result: null });
  }
}, 20_000);

it("does not call the verifier for a wrong seller, host identity, scope, or expired challenge", async () => {
  const challenge = await beginSellerOnboarding({
    ...identity,
    actor: "staff-1",
    expiresInMs: 60_000,
  });
  const verify = vi.fn(async () => evidence);
  for (const changes of [
    { sellerId: "seller-other" },
    { sellerSubject: "host-other" },
    { currency: "EUR" },
    { scope: { ...scope, account: "acct_other" } },
  ]) {
    expect(
      await completeSellerOnboarding({ ...identity, ...changes, token: challenge.token, verify }),
    ).toEqual({ status: "invalid" });
  }
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_001);
  try {
    expect(await completeSellerOnboarding({ ...identity, token: challenge.token, verify })).toEqual(
      { status: "invalid" },
    );
  } finally {
    clock.mockRestore();
  }
  expect(verify).not.toHaveBeenCalled();
}, 20_000);

it("does not trust invalid provider evidence or expose provider errors", async () => {
  const challenge = await beginSellerOnboarding({
    ...identity,
    actor: "staff-1",
    expiresInMs: 60_000,
  });
  expect(
    await completeSellerOnboarding({
      ...identity,
      token: challenge.token,
      verify: async () => ({ ...evidence, currency: "EUR" }),
    }),
  ).toEqual({ status: "invalid" });
  expect(
    await completeSellerOnboarding({
      ...identity,
      token: challenge.token,
      verify: async () => {
        throw new Error("provider-secret");
      },
    }),
  ).toEqual({ status: "unavailable" });
  expect((await listAs(context, { collection: "marketplace_seller_account" })).items).toHaveLength(
    0,
  );
}, 20_000);

it("rejects a provider account already associated with another seller", async () => {
  const first = await beginSellerOnboarding({ ...identity, actor: "staff-1", expiresInMs: 60_000 });
  expect(
    await completeSellerOnboarding({
      ...identity,
      token: first.token,
      verify: async () => evidence,
    }),
  ).toMatchObject({ status: "associated" });
  const secondIdentity = { ...identity, sellerId: "seller-two", sellerSubject: "host-user-456" };
  const second = await beginSellerOnboarding({
    ...secondIdentity,
    actor: "staff-1",
    expiresInMs: 60_000,
  });
  expect(
    await completeSellerOnboarding({
      ...secondIdentity,
      token: second.token,
      verify: async () => evidence,
    }),
  ).toEqual({ status: "conflict" });
}, 20_000);

it("allows exactly one concurrent completion of a challenge", async () => {
  const challenge = await beginSellerOnboarding({
    ...identity,
    actor: "staff-1",
    expiresInMs: 60_000,
  });
  const results = await Promise.all(
    [1, 2].map(() =>
      completeSellerOnboarding({
        ...identity,
        token: challenge.token,
        verify: async () => evidence,
      }),
    ),
  );
  expect(results.filter((result) => result.status === "associated")).toHaveLength(1);
  expect(results.filter((result) => result.status === "invalid")).toHaveLength(1);
  expect((await listAs(context, { collection: "marketplace_seller_account" })).items).toHaveLength(
    2,
  );
}, 20_000);

it("rechecks expiration after provider verification and stores no association", async () => {
  const challenge = await beginSellerOnboarding({
    ...identity,
    actor: "staff-1",
    expiresInMs: 60_000,
  });
  const clock = vi.spyOn(Date, "now");
  try {
    const result = await completeSellerOnboarding({
      ...identity,
      token: challenge.token,
      verify: async () => {
        clock.mockReturnValue(challenge.expiresAt + 1);
        return evidence;
      },
    });
    expect(result).toEqual({ status: "invalid" });
    expect(
      (await listAs(context, { collection: "marketplace_seller_account" })).items,
    ).toHaveLength(0);
  } finally {
    clock.mockRestore();
  }
}, 20_000);

it("fails closed when the same seller tries to replace an associated destination", async () => {
  const first = await beginSellerOnboarding({ ...identity, actor: "staff-1", expiresInMs: 60_000 });
  expect(
    await completeSellerOnboarding({
      ...identity,
      token: first.token,
      verify: async () => evidence,
    }),
  ).toMatchObject({ status: "associated" });
  const second = await beginSellerOnboarding({
    ...identity,
    actor: "staff-1",
    expiresInMs: 60_000,
  });
  expect(
    await completeSellerOnboarding({
      ...identity,
      token: second.token,
      verify: async () => ({ ...evidence, providerAccountRef: "acct_different" }),
    }),
  ).toEqual({ status: "conflict" });
}, 20_000);

it.skipIf(!process.env.TANCOMMERCE_TEST_POSTGRES_URL)(
  "prevents two sellers from claiming one account across PostgreSQL transactions",
  async () => {
    const second = { ...identity, sellerId: "seller-two", sellerSubject: "host-user-456" };
    const firstChallenge = await beginSellerOnboarding({
      ...identity,
      actor: "staff-1",
      expiresInMs: 60_000,
    });
    const secondChallenge = await beginSellerOnboarding({
      ...second,
      actor: "staff-1",
      expiresInMs: 60_000,
    });
    const storage = await getStorage();
    const transaction = storage.transaction.bind(storage);
    const transactions = new Set<StorageOps>();
    let release: (() => void) | undefined;
    const overlapping = new Promise<void>((resolve) => {
      release = resolve;
    });
    storage.transaction = (run) =>
      transaction(async (tx) => {
        if (transactions.size < 2) {
          transactions.add(tx);
          if (transactions.size === 2) {
            release?.();
          }
          await overlapping;
        }
        return run(tx);
      });
    try {
      const results = await Promise.all([
        completeSellerOnboarding({
          ...identity,
          token: firstChallenge.token,
          verify: async () => evidence,
        }),
        completeSellerOnboarding({
          ...second,
          token: secondChallenge.token,
          verify: async () => evidence,
        }),
      ]);
      expect(transactions.size).toBe(2);
      expect(results.filter((result) => result.status === "associated")).toHaveLength(1);
      expect(results.filter((result) => result.status === "conflict")).toHaveLength(1);
      expect(
        (await listAs(context, { collection: "marketplace_seller_account" })).items,
      ).toHaveLength(2);
    } finally {
      storage.transaction = transaction;
    }
  },
  30_000,
);
