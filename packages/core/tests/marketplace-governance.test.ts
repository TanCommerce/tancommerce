import { publicContext } from "@tanstack/cms-core/server";
import type { CmsOpContext, Doc } from "@tanstack/cms-core";
import { expect, it, vi } from "vite-plus/test";
import { createCartOps } from "../src/cart.ts";
import { marketplacePolicyOps } from "../src/marketplace-policy-ops.ts";
import {
  marketplacePolicyRecordId,
  marketplaceSellerRecordId,
  resolveMarketplaceGovernance,
} from "../src/marketplace-governance.ts";
import type {
  MarketplaceGovernanceTransaction,
  MarketplacePolicyManagementConfig,
} from "../src/types.ts";

const config: MarketplacePolicyManagementConfig = {
  marketplaceId: "market-a",
  initialPolicy: { defaultCommissionBps: 2500, feeBearer: "platform", routing: "payment" },
  authorize: vi.fn(async () => true),
  resolveSellerIdentity: vi.fn(async () => "a".repeat(64)),
};

function fixedVendorCommission(amount: number) {
  return { currency: "NGN", amount };
}

function storage(rows: Record<string, Doc>): MarketplaceGovernanceTransaction {
  return {
    async lockCollection() {},
    async getDocument(collection: string, id: string) {
      const doc = rows[`${collection}:${id}`];
      return doc ? { id, doc } : null;
    },
    async getDocuments(collection: string, ids: Array<string>) {
      return ids.flatMap((id) => {
        const doc = rows[`${collection}:${id}`];
        return doc ? [{ id, doc }] : [];
      });
    },
  };
}

it("uses revisioned marketplace policy and preserves zero overrides", async () => {
  const db = storage({
    [`marketplace_policy:${marketplacePolicyRecordId("market-a")}`]: {
      policy: {
        marketplaceId: "market-a",
        defaultCommissionBps: 3000,
        feeBearer: "seller",
        routing: "fulfillment",
        revision: 4,
        updatedAt: 10,
        updatedBy: "staff-a",
      },
    },
    [`marketplace_seller:${marketplaceSellerRecordId("market-a", "seller-a")}`]: {
      seller: {
        marketplaceId: "market-a",
        sellerId: "seller-a",
        hostIdentityHash: "a".repeat(64),
        status: "active",
        commissionOverrideBps: 0,
        revision: 2,
        updatedAt: 11,
        updatedBy: "staff-a",
      },
    },
  });
  const result = await resolveMarketplaceGovernance({
    config,
    marketplaceId: "market-a",
    lines: [{ variantId: "sku-a", sellerId: "seller-a" }],
    request: new Request("https://store.example.test"),
    transaction: db,
  });
  expect(result).toEqual({
    policyRevision: "4",
    defaultCommissionBps: 3000,
    feeBearer: "seller",
    routing: "fulfillment",
    lines: [{ variantId: "sku-a", sellerId: "seller-a", commissionBps: 0 }],
  });
});

it("prefers a trusted product commission over seller policy, including explicit zero", async () => {
  const db = storage({
    [`marketplace_seller:${marketplaceSellerRecordId("market-a", "seller-a")}`]: {
      seller: {
        marketplaceId: "market-a",
        sellerId: "seller-a",
        hostIdentityHash: "a".repeat(64),
        status: "active",
        commissionOverrideBps: 3000,
        revision: 1,
        updatedAt: 1,
        updatedBy: "staff-a",
      },
    },
  });
  const resolve = (productCommissionBps: number) =>
    resolveMarketplaceGovernance({
      config,
      marketplaceId: "market-a",
      lines: [{ variantId: "sku-a", sellerId: "seller-a", productCommissionBps }],
      request: new Request("https://store.example.test"),
      transaction: db,
    });

  await expect(resolve(1250)).resolves.toMatchObject({
    lines: [{ variantId: "sku-a", sellerId: "seller-a", commissionBps: 1250 }],
  });
  await expect(resolve(0)).resolves.toMatchObject({
    lines: [{ variantId: "sku-a", sellerId: "seller-a", commissionBps: 0 }],
  });
});

it("fails closed for an unconfigured, restricted, or foreign marketplace seller", async () => {
  await expect(
    resolveMarketplaceGovernance({
      config,
      marketplaceId: "market-b",
      lines: [{ variantId: "sku-a", sellerId: "seller-a" }],
      request: new Request("https://store.example.test"),
      transaction: storage({}),
    }),
  ).rejects.toThrow("Marketplace checkout is unavailable");
  await expect(
    resolveMarketplaceGovernance({
      config,
      marketplaceId: "market-a",
      lines: [{ variantId: "sku-a", sellerId: "seller-a" }],
      request: new Request("https://store.example.test"),
      transaction: storage({
        [`marketplace_seller:${marketplaceSellerRecordId("market-a", "seller-a")}`]: {
          seller: {
            marketplaceId: "market-a",
            sellerId: "seller-a",
            hostIdentityHash: "a".repeat(64),
            status: "restricted",
            revision: 1,
            updatedAt: 1,
            updatedBy: "staff-a",
          },
        },
      }),
    }),
  ).rejects.toThrow("not eligible");
  await expect(
    resolveMarketplaceGovernance({
      config,
      marketplaceId: "market-a",
      lines: [{ variantId: "sku-a", sellerId: "seller-a" }],
      request: new Request("https://store.example.test"),
      transaction: storage({}),
    }),
  ).rejects.toThrow("not configured");
});

it("registers guarded policy ops only when configured", async () => {
  const ops = marketplacePolicyOps(config);
  const names = [
    "tancommerceGetMarketplacePolicy",
    "tancommerceSetMarketplacePolicy",
    "tancommerceSetMarketplaceSeller",
  ];
  expect(ops.map((op) => op.name)).toEqual(names);
  expect(createCartOps("store", () => "shopper", true).some((op) => names.includes(op.name))).toBe(
    false,
  );
  const configured = createCartOps("store", () => "shopper", true, undefined, {
    marketplace: {
      policyManagement: config,
      lockForCheckout: async () => {},
      resolve: async () => ({
        marketplaceId: "market-a",
        policyRevision: "unused",
        defaultCommissionBps: 2500,
        feeBearer: "platform",
        routing: "payment",
        lines: [],
        discounts: [],
      }),
    },
  });
  expect(configured.map((op) => op.name)).toEqual(expect.arrayContaining(names));
  const ctx: CmsOpContext = {
    actor: "mcp",
    request: new Request("https://store.example.test"),
    access: publicContext(),
    session: {
      isAuthenticated: true,
      isAdmin: true,
      role: "admin",
      user: { id: "admin" },
      permissions: [],
    },
  };
  await expect(ops[0].run({}, ctx)).rejects.toThrow("access");
  await expect(
    ops[0].run(
      {},
      {
        ...ctx,
        actor: "api",
        session: { ...ctx.session, scope: { apiKeyId: "key" } },
      },
    ),
  ).rejects.toThrow("access");
  await expect(
    ops[0].run(
      {},
      {
        ...ctx,
        actor: "api",
        session: { ...ctx.session, agent: "agent" },
      },
    ),
  ).rejects.toThrow("access");
});

it("resolves fixed vendor earnings at product, seller and store levels", async () => {
  const fixed = fixedVendorCommission;
  const db = storage({
    [`marketplace_policy:${marketplacePolicyRecordId("market-a")}`]: {
      policy: {
        marketplaceId: "market-a",
        defaultCommissionBps: 2500,
        defaultVendorFixedCommission: fixed(50),
        feeBearer: "platform",
        routing: "payment",
        revision: 1,
        updatedAt: 1,
        updatedBy: "staff",
      },
    },
    [`marketplace_seller:${marketplaceSellerRecordId("market-a", "seller-a")}`]: {
      seller: {
        marketplaceId: "market-a",
        sellerId: "seller-a",
        hostIdentityHash: "a".repeat(64),
        status: "active",
        vendorFixedCommissionOverride: fixed(75),
        revision: 1,
        updatedAt: 1,
        updatedBy: "staff",
      },
    },
  });
  const result = await resolveMarketplaceGovernance({
    config,
    marketplaceId: "market-a",
    transaction: db,
    request: new Request("https://store.example.test"),
    lines: [
      { variantId: "a", sellerId: "seller-a", productVendorFixedCommission: fixed(0) },
      { variantId: "b", sellerId: "seller-a" },
      { variantId: "c", sellerId: "seller-a", productCommissionBps: 1200 },
    ],
  });
  expect(result.lines).toEqual([
    { variantId: "a", sellerId: "seller-a", productVendorFixedCommission: fixed(0) },
    { variantId: "b", sellerId: "seller-a", productVendorFixedCommission: fixed(75) },
    { variantId: "c", sellerId: "seller-a", commissionBps: 1200 },
  ]);
  const fallback = await resolveMarketplaceGovernance({
    config: {
      ...config,
      initialPolicy: { ...config.initialPolicy, defaultVendorFixedCommission: fixed(50) },
    },
    marketplaceId: "market-a",
    transaction: storage({
      [`marketplace_seller:${marketplaceSellerRecordId("market-a", "seller-a")}`]: {
        seller: {
          marketplaceId: "market-a",
          sellerId: "seller-a",
          hostIdentityHash: "a".repeat(64),
          status: "active",
          revision: 1,
          updatedAt: 1,
          updatedBy: "staff",
        },
      },
    }),
    request: new Request("https://store.example.test"),
    lines: [{ variantId: "a", sellerId: "seller-a" }],
  });
  expect(fallback.lines[0]).toMatchObject({ productVendorFixedCommission: fixed(50) });
});
