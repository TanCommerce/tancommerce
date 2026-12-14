import { publicContext } from "@tanstack/cms-core/server";
import type { CmsOpContext } from "@tanstack/cms-core";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { marketplaceFulfillmentOps } from "../src/marketplace-fulfillment-ops.ts";
import { marketplaceOnboardingOps } from "../src/marketplace-onboarding-ops.ts";

const mocks = vi.hoisted(() => {
  const transaction = { marker: "authorized-transaction" };
  const storage = {
    transaction: vi.fn(async <T>(run: (tx: typeof transaction) => T): Promise<T> =>
      run(transaction),
    ),
  };
  return {
    transaction,
    storage,
    getCheckoutStorage: vi.fn(async () => storage),
    recordFulfillment: vi.fn(async (_input: unknown, _transaction: unknown) => ({
      status: "fulfilled",
      revision: 1,
    })),
    revokeFulfillment: vi.fn(async (_input: unknown, _transaction: unknown) => ({
      status: "revoked",
      revision: 2,
    })),
    beginOnboarding: vi.fn(async (_input: unknown, _transaction: unknown) => ({
      token: "a".repeat(64),
      expiresAt: Date.now() + 600_000,
    })),
    completeOnboarding: vi.fn(),
  };
});

vi.mock("../src/checkout-store.ts", () => ({ getCheckoutStorage: mocks.getCheckoutStorage }));
vi.mock("../src/marketplace-fulfillment.ts", () => ({
  recordMarketplaceFulfillment: mocks.recordFulfillment,
  revokeMarketplaceFulfillment: mocks.revokeFulfillment,
}));
vi.mock("../src/marketplace-onboarding.ts", () => ({
  beginSellerOnboarding: mocks.beginOnboarding,
  completeSellerOnboarding: mocks.completeOnboarding,
}));

const ctx: CmsOpContext = {
  actor: "api",
  request: new Request("https://store.example.test"),
  access: publicContext(),
  session: {
    isAuthenticated: true,
    isAdmin: false,
    role: "staff",
    user: { id: "staff-a" },
    permissions: [],
  },
};

beforeEach(() => {
  vi.clearAllMocks();
});

it("passes the authorized transaction through fulfillment writes", async () => {
  let authorizationTransaction: unknown;
  let evidenceTransaction: unknown;
  const operations = marketplaceFulfillmentOps({
    authorize: async (value) => {
      authorizationTransaction = value.transaction;
      return true;
    },
    resolveEvidence: async (value) => {
      evidenceTransaction = value.transaction;
      return { evidenceRevision: "host-v1", units: [{ lineId: "line-a", quantity: 1 }] };
    },
  });

  await operations[0].run({ orderId: "order-a", sellerId: "seller-a", expectedRevision: 0 }, ctx);
  expect(authorizationTransaction).toBe(mocks.transaction);
  expect(evidenceTransaction).toBe(mocks.transaction);
  expect(mocks.recordFulfillment).toHaveBeenCalledWith(
    expect.objectContaining({ orderId: "order-a", sellerId: "seller-a" }),
    mocks.transaction,
  );

  await operations[1].run({ orderId: "order-a", sellerId: "seller-a", expectedRevision: 1 }, ctx);
  expect(mocks.revokeFulfillment).toHaveBeenCalledWith(
    expect.objectContaining({ orderId: "order-a", sellerId: "seller-a" }),
    mocks.transaction,
  );
  expect(mocks.storage.transaction).toHaveBeenCalledTimes(2);
});

it("passes the authorized transaction through onboarding challenge creation", async () => {
  let authorizationTransaction: unknown;
  const operations = marketplaceOnboardingOps({
    authorizeAndResolve: async (value) => {
      authorizationTransaction = value.transaction;
      return {
        scope: { marketplace: "market-a", account: "acct-platform", environment: "test" },
        sellerSubject: "seller-subject-a",
      };
    },
    verify: async () => null,
  });
  const input = { sellerId: "seller-a", providerId: "stripe", currency: "USD" };

  await operations[0].run(input, ctx);
  expect(authorizationTransaction).toBe(mocks.transaction);
  expect(mocks.beginOnboarding).toHaveBeenCalledWith(
    expect.objectContaining({ sellerId: "seller-a", actor: "staff-a" }),
    mocks.transaction,
  );
  expect(mocks.storage.transaction).toHaveBeenCalledOnce();
});
