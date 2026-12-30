import { createHash } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { z } from "zod";
import { vendorFixedCommissionSchema } from "./marketplace-commission.ts";
import type { VendorFixedCommission } from "./marketplace-commission.ts";
import { marketplacePolicyCollection, marketplaceSellerCollection } from "./collections/index.ts";
import type {
  MarketplaceGovernanceTransaction,
  MarketplacePolicy,
  MarketplacePolicyManagementConfig,
} from "./types.ts";

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const policySchema = z.strictObject({
  marketplaceId: id,
  defaultCommissionBps: z.int().min(0).max(10_000),
  defaultVendorFixedCommission: vendorFixedCommissionSchema.optional(),
  feeBearer: z.enum(["platform", "seller", "customer"]),
  routing: z.enum(["payment", "fulfillment"]),
  revision: z.int().nonnegative(),
  updatedAt: z.int().nonnegative(),
  updatedBy: id,
});
const sellerSchema = z
  .strictObject({
    marketplaceId: id,
    sellerId: id,
    hostIdentityHash: z.hash("sha256"),
    status: z.enum(["pending", "active", "restricted", "disabled"]),
    commissionOverrideBps: z.int().min(0).max(10_000).optional(),
    vendorFixedCommissionOverride: vendorFixedCommissionSchema.optional(),
    revision: z.int().nonnegative(),
    updatedAt: z.int().nonnegative(),
    updatedBy: id,
  })
  .refine(
    (seller) =>
      seller.commissionOverrideBps === undefined ||
      seller.vendorFixedCommissionOverride === undefined,
    "Choose one seller commission override.",
  );

export function marketplacePolicyRecordId(marketplaceId: string) {
  return `policy-${createHash("sha256").update(marketplaceId).digest("hex")}`;
}

export function marketplaceSellerRecordId(marketplaceId: string, sellerId: string) {
  return `seller-${createHash("sha256")
    .update(JSON.stringify([marketplaceId, sellerId]))
    .digest("hex")}`;
}

export async function lockMarketplaceGovernance(transaction: MarketplaceGovernanceTransaction) {
  if (!transaction.lockCollection) {
    throw new CmsError(
      "Marketplace policy requires storage collection locks for checkout.",
      "NOT_CONFIGURED",
    );
  }
  await transaction.lockCollection(marketplacePolicyCollection.name);
  await transaction.lockCollection(marketplaceSellerCollection.name);
}

export async function lockMarketplacePolicy(transaction: MarketplaceGovernanceTransaction) {
  if (!transaction.lockCollection) {
    throw new CmsError(
      "Marketplace policy requires storage collection locks for checkout.",
      "NOT_CONFIGURED",
    );
  }
  await transaction.lockCollection(marketplacePolicyCollection.name);
}

export function initialMarketplacePolicy(
  config: MarketplacePolicyManagementConfig,
): MarketplacePolicy {
  return policySchema.parse({
    marketplaceId: config.marketplaceId,
    ...config.initialPolicy,
    revision: 0,
    updatedAt: 0,
    updatedBy: "system",
  });
}

export async function readMarketplacePolicy(
  transaction: MarketplaceGovernanceTransaction,
  config: MarketplacePolicyManagementConfig,
): Promise<MarketplacePolicy> {
  const row = await transaction.getDocument(
    marketplacePolicyCollection.name,
    marketplacePolicyRecordId(config.marketplaceId),
  );
  if (!row) {
    return initialMarketplacePolicy(config);
  }
  const policy = policySchema.safeParse(row.doc.policy);
  if (row.deletedAt || !policy.success || policy.data.marketplaceId !== config.marketplaceId) {
    throw new CmsError("Marketplace policy state is unavailable.", "INTERNAL");
  }
  return policy.data;
}

/** Lock and resolve core-managed policy and seller eligibility in the checkout transaction. */
export async function resolveMarketplaceGovernance(input: {
  config: MarketplacePolicyManagementConfig;
  marketplaceId: string;
  lines: Array<{
    variantId: string;
    sellerId?: string;
    commissionBps?: number;
    productCommissionBps?: number;
    productVendorFixedCommission?: VendorFixedCommission;
  }>;
  request: Request;
  transaction?: MarketplaceGovernanceTransaction;
}) {
  const { config, marketplaceId, lines, request, transaction } = input;
  if (marketplaceId !== config.marketplaceId) {
    throw new CmsError("Marketplace checkout is unavailable.", "CONFLICT");
  }
  let storage = transaction;
  if (!storage) {
    storage = await (await import("./checkout-store.ts")).getCheckoutStorage();
  }
  const sellerIds = [...new Set(lines.flatMap((line) => (line.sellerId ? [line.sellerId] : [])))];
  const hostIdentityHashes = new Map<string, string>();
  for (const sellerId of [...sellerIds].sort()) {
    let hostIdentityHash: string | null;
    try {
      hostIdentityHash = await config.resolveSellerIdentity({
        request,
        ...(transaction && { transaction }),
        sellerId,
      });
    } catch {
      throw new CmsError("Marketplace seller identity is unavailable.", "INTERNAL");
    }
    const identityHash = z.hash("sha256").safeParse(hostIdentityHash);
    if (!identityHash.success) {
      throw new CmsError("Marketplace seller identity is not eligible for checkout.", "CONFLICT");
    }
    hostIdentityHashes.set(sellerId, identityHash.data);
  }
  if (transaction) {
    await lockMarketplaceGovernance(transaction);
  }
  const policy = await readMarketplacePolicy(storage, config);
  const sellerRows = sellerIds.length
    ? await storage.getDocuments(
        marketplaceSellerCollection.name,
        sellerIds.map((sellerId) => marketplaceSellerRecordId(config.marketplaceId, sellerId)),
      )
    : [];
  const sellers = new Map<string, z.infer<typeof sellerSchema>>();
  for (const row of sellerRows) {
    const seller = sellerSchema.safeParse(row.doc.seller);
    if (
      row.deletedAt ||
      !seller.success ||
      seller.data.marketplaceId !== config.marketplaceId ||
      seller.data.status !== "active"
    ) {
      throw new CmsError("A marketplace seller is not eligible for checkout.", "CONFLICT");
    }
    sellers.set(seller.data.sellerId, seller.data);
  }
  if (sellerIds.some((sellerId) => !sellers.has(sellerId))) {
    throw new CmsError("A marketplace seller is not configured for checkout.", "CONFLICT");
  }
  for (const sellerId of sellerIds) {
    if (hostIdentityHashes.get(sellerId) !== sellers.get(sellerId)?.hostIdentityHash) {
      throw new CmsError("Marketplace seller identity is not eligible for checkout.", "CONFLICT");
    }
  }
  return {
    policyRevision: String(policy.revision),
    defaultCommissionBps: policy.defaultCommissionBps,
    ...(policy.defaultVendorFixedCommission
      ? { defaultVendorFixedCommission: policy.defaultVendorFixedCommission }
      : null),
    feeBearer: policy.feeBearer,
    routing: policy.routing,
    lines: lines.map((line) => {
      if (!line.sellerId) {
        return { variantId: line.variantId };
      }
      const seller = sellers.get(line.sellerId);
      const fixed =
        line.productCommissionBps !== undefined
          ? undefined
          : (line.productVendorFixedCommission ??
            (seller?.commissionOverrideBps !== undefined
              ? undefined
              : seller?.vendorFixedCommissionOverride) ??
            (seller?.commissionOverrideBps !== undefined || line.commissionBps !== undefined
              ? undefined
              : policy.defaultVendorFixedCommission));
      return {
        variantId: line.variantId,
        sellerId: line.sellerId,
        ...(fixed
          ? { productVendorFixedCommission: fixed }
          : {
              commissionBps:
                line.productCommissionBps ?? seller?.commissionOverrideBps ?? line.commissionBps,
            }),
      };
    }),
  };
}

export const marketplacePolicyDocumentSchema = policySchema;
export const marketplaceSellerDocumentSchema = sellerSchema;
