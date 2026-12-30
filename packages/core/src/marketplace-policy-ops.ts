import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import { vendorFixedCommissionSchema } from "./marketplace-commission.ts";
import { appendMarketplaceAudit } from "./marketplace-audit.ts";
import { marketplacePolicyCollection, marketplaceSellerCollection } from "./collections/index.ts";
import {
  initialMarketplacePolicy,
  lockMarketplaceGovernance,
  lockMarketplacePolicy,
  marketplacePolicyDocumentSchema,
  marketplacePolicyRecordId,
  marketplaceSellerDocumentSchema,
  marketplaceSellerRecordId,
  readMarketplacePolicy,
} from "./marketplace-governance.ts";
import type { MarketplacePolicyManagementConfig } from "./types.ts";

const writeContext = systemContext("update authorized TanCommerce marketplace settings");
const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const policyInput = z.strictObject({
  expectedRevision: z.int().nonnegative(),
  defaultCommissionBps: z.int().min(0).max(10_000),
  defaultVendorFixedCommission: vendorFixedCommissionSchema.nullable().optional(),
  feeBearer: z.enum(["platform", "seller", "customer"]),
  routing: z.enum(["payment", "fulfillment"]),
});
const sellerInput = z
  .strictObject({
    sellerId: id,
    expectedRevision: z.int().nonnegative(),
    status: z.enum(["pending", "active", "restricted", "disabled"]),
    commissionOverrideBps: z.int().min(0).max(10_000).nullable().optional(),
    vendorFixedCommissionOverride: vendorFixedCommissionSchema.nullable().optional(),
  })
  .refine(
    (data) =>
      data.commissionOverrideBps === null ||
      data.commissionOverrideBps === undefined ||
      data.vendorFixedCommissionOverride === null ||
      data.vendorFixedCommissionOverride === undefined,
    "Choose one seller commission override.",
  );

function staff(ctx: CmsOpContext, collection: "marketplace_policy" | "marketplace_seller") {
  const { request, session } = ctx;
  if (
    !request ||
    !["api", "human"].includes(ctx.actor) ||
    session.agent ||
    !session.isAuthenticated ||
    !session.user?.id ||
    !session.role ||
    session.scope?.apiKeyId ||
    (session.scope?.collections && !session.scope.collections.includes(collection))
  ) {
    throw new CmsError("Marketplace settings access is required.", "FORBIDDEN");
  }
  return { request, session };
}

async function authorize(
  config: MarketplacePolicyManagementConfig,
  ctx: CmsOpContext,
  action: "read_policy" | "update_policy" | "update_seller",
  transaction: Parameters<MarketplacePolicyManagementConfig["authorize"]>[0]["transaction"],
  sellerId?: string,
) {
  const { request, session } = staff(
    ctx,
    action === "update_seller" ? "marketplace_seller" : "marketplace_policy",
  );
  let allowed: boolean;
  try {
    allowed = await config.authorize({ session, request, transaction, action, sellerId });
  } catch {
    throw new CmsError("Marketplace settings authorization is unavailable.", "INTERNAL");
  }
  if (allowed !== true) {
    throw new CmsError("Marketplace settings access is required.", "FORBIDDEN");
  }
  return { request, session };
}

/** Policy and seller mutation operations are opt-in and require a host grant on every call. */
export function marketplacePolicyOps(config: MarketplacePolicyManagementConfig) {
  initialMarketplacePolicy(config);
  if (
    typeof config.authorize !== "function" ||
    typeof config.resolveSellerIdentity !== "function"
  ) {
    throw new Error("Marketplace policy authorization and seller identity resolvers are required.");
  }
  return [
    defineOp({
      name: "tancommerceGetMarketplacePolicy",
      method: "GET",
      access: "public",
      description: "Read the authorized marketplace's current payment and commission policy.",
      input: z.strictObject({}),
      async run(_input, ctx) {
        staff(ctx, "marketplace_policy");
        const { getCheckoutStorage } = await import("./checkout-store.ts");
        const storage = await getCheckoutStorage();
        return storage.transaction(async (transaction) => {
          await authorize(config, ctx, "read_policy", transaction);
          await lockMarketplacePolicy(transaction);
          return readMarketplacePolicy(transaction, config);
        });
      },
    }),
    defineOp({
      name: "tancommerceSetMarketplacePolicy",
      method: "POST",
      access: "public",
      description: "Update the authorized marketplace policy using optimistic revision control.",
      input: policyInput,
      async run(input, ctx) {
        const data = policyInput.parse(input);
        const { session } = staff(ctx, "marketplace_policy");
        const { getCheckoutStorage } = await import("./checkout-store.ts");
        const storage = await getCheckoutStorage();
        return storage.transaction(async (transaction) => {
          await authorize(config, ctx, "update_policy", transaction);
          await lockMarketplacePolicy(transaction);
          const current = await readMarketplacePolicy(transaction, config);
          if (current.revision !== data.expectedRevision) {
            throw new CmsError("Marketplace policy changed. Reload and try again.", "CONFLICT");
          }
          const policy = marketplacePolicyDocumentSchema.parse({
            marketplaceId: config.marketplaceId,
            defaultCommissionBps: data.defaultCommissionBps,
            ...(data.defaultVendorFixedCommission === undefined
              ? current.defaultVendorFixedCommission
                ? { defaultVendorFixedCommission: current.defaultVendorFixedCommission }
                : null
              : data.defaultVendorFixedCommission
                ? { defaultVendorFixedCommission: data.defaultVendorFixedCommission }
                : null),
            feeBearer: data.feeBearer,
            routing: data.routing,
            revision: current.revision + 1,
            updatedAt: Date.now(),
            updatedBy: session.user!.id,
          });
          const id = marketplacePolicyRecordId(config.marketplaceId);
          const row = await transaction.getDocument(marketplacePolicyCollection.name, id);
          await commitDocument(
            marketplacePolicyCollection.name,
            id,
            { policy, published: false },
            {
              ctx: writeContext,
              actor: session.user!.id,
              expectedRevision: row ? z.int().positive().parse(row.doc._revision) : 0,
              expectedPendingVersion: 0,
            },
          );
          await appendMarketplaceAudit(
            transaction,
            {
              marketplaceId: config.marketplaceId,
              actor: session.user!.id,
              action: "marketplace.policy.updated",
              outcome: "success",
              targetType: "marketplace",
              targetId: config.marketplaceId,
              at: policy.updatedAt,
            },
            `policy:${policy.revision}`,
          );
          return policy;
        });
      },
    }),
    defineOp({
      name: "tancommerceSetMarketplaceSeller",
      method: "POST",
      access: "public",
      description: "Update seller eligibility and an optional explicit commission override.",
      input: sellerInput,
      async run(input, ctx) {
        const data = sellerInput.parse(input);
        const { request, session } = staff(ctx, "marketplace_seller");
        const { getCheckoutStorage } = await import("./checkout-store.ts");
        const storage = await getCheckoutStorage();
        return storage.transaction(async (transaction) => {
          await authorize(config, ctx, "update_seller", transaction, data.sellerId);
          let hostIdentityHash: string | null;
          try {
            hostIdentityHash = await config.resolveSellerIdentity({
              request,
              transaction,
              sellerId: data.sellerId,
            });
          } catch {
            throw new CmsError("Seller identity verification is unavailable.", "INTERNAL");
          }
          const identityHash = z.hash("sha256").safeParse(hostIdentityHash);
          if (!identityHash.success) {
            throw new CmsError("Seller identity could not be verified.", "FORBIDDEN");
          }
          await lockMarketplaceGovernance(transaction);
          const id = marketplaceSellerRecordId(config.marketplaceId, data.sellerId);
          const row = await transaction.getDocument(marketplaceSellerCollection.name, id);
          let currentRevision = 0;
          let commissionOverrideBps: number | undefined;
          let vendorFixedCommissionOverride:
            | z.infer<typeof vendorFixedCommissionSchema>
            | undefined;
          if (row) {
            const current = marketplaceSellerDocumentSchema.safeParse(row.doc.seller);
            if (
              row.deletedAt ||
              !current.success ||
              current.data.marketplaceId !== config.marketplaceId ||
              current.data.sellerId !== data.sellerId
            ) {
              throw new CmsError("Seller settings are unavailable.", "INTERNAL");
            }
            currentRevision = current.data.revision;
            commissionOverrideBps = current.data.commissionOverrideBps;
            vendorFixedCommissionOverride = current.data.vendorFixedCommissionOverride;
          }
          if (currentRevision !== data.expectedRevision) {
            throw new CmsError("Seller settings changed. Reload and try again.", "CONFLICT");
          }
          if (data.commissionOverrideBps === null) {
            commissionOverrideBps = undefined;
          } else if (data.commissionOverrideBps !== undefined) {
            commissionOverrideBps = data.commissionOverrideBps;
          }
          if (data.vendorFixedCommissionOverride !== undefined) {
            vendorFixedCommissionOverride = data.vendorFixedCommissionOverride ?? undefined;
            if (vendorFixedCommissionOverride) {
              commissionOverrideBps = undefined;
            }
          }
          if (data.commissionOverrideBps !== null && data.commissionOverrideBps !== undefined) {
            vendorFixedCommissionOverride = undefined;
          }
          const seller = marketplaceSellerDocumentSchema.parse({
            marketplaceId: config.marketplaceId,
            sellerId: data.sellerId,
            hostIdentityHash: identityHash.data,
            status: data.status,
            ...(commissionOverrideBps !== undefined && { commissionOverrideBps }),
            ...(vendorFixedCommissionOverride && { vendorFixedCommissionOverride }),
            revision: currentRevision + 1,
            updatedAt: Date.now(),
            updatedBy: session.user!.id,
          });
          await commitDocument(
            marketplaceSellerCollection.name,
            id,
            { seller, published: false },
            {
              ctx: writeContext,
              actor: session.user!.id,
              expectedRevision: row ? z.int().positive().parse(row.doc._revision) : 0,
              expectedPendingVersion: 0,
            },
          );
          await appendMarketplaceAudit(
            transaction,
            {
              marketplaceId: config.marketplaceId,
              actor: session.user!.id,
              action: "marketplace.seller.updated",
              outcome: "success",
              targetType: "seller",
              targetId: seller.sellerId,
              sellerId: seller.sellerId,
              at: seller.updatedAt,
            },
            `seller:${seller.sellerId}:revision:${seller.revision}`,
          );
          return {
            marketplaceId: seller.marketplaceId,
            sellerId: seller.sellerId,
            status: seller.status,
            commissionOverrideBps: seller.commissionOverrideBps,
            vendorFixedCommissionOverride: seller.vendorFixedCommissionOverride,
            revision: seller.revision,
          };
        });
      },
    }),
  ] as const;
}
