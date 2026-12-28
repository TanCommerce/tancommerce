import { randomUUID } from "node:crypto";
import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { getCheckoutStorage } from "./checkout-store.ts";
import { catalogCurrencies } from "./catalog-currency-prices.ts";
import { couponCollection } from "./collections/index.ts";
import { isValidCouponCode, normalizeCouponCode } from "./coupon-code.ts";
import type { MarketplaceSellerViewConfig } from "./types.ts";

const collection = couponCollection.name;
const context = systemContext("manage coupons for the verified marketplace seller");
const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value.trim() === value);
const scopeSchema = z.strictObject({ marketplaceId: id, sellerId: id });
const terms = z.object({
  status: z.enum(["active", "disabled"]),
  discountType: z.enum(["percent", "fixed_product", "fixed_cart"]),
  amount: z.int().nonnegative().safe(),
  freeShipping: z.boolean().default(false),
  currency: z.preprocess(
    (value) => (value === "" || value === null ? undefined : value),
    z.enum(catalogCurrencies).optional(),
  ),
  startsAt: z.preprocess(
    (value) => (value === "" || value === null ? undefined : value),
    z.iso.datetime({ offset: true }).optional(),
  ),
  expiresAt: z.preprocess(
    (value) => (value === "" || value === null ? undefined : value),
    z.iso.datetime({ offset: true }).optional(),
  ),
  usageLimit: z.int().nonnegative().safe().default(0),
});
const saveInput = terms
  .extend({
    couponId: id.optional(),
    revision: z.int().positive().optional(),
    code: z.string().max(128).transform(normalizeCouponCode).refine(isValidCouponCode),
  })
  .strict()
  .refine((value) => (value.couponId === undefined) === (value.revision === undefined));

type ResolveAccess = NonNullable<MarketplaceSellerViewConfig["resolveCouponAccess"]>;

async function resolveScope(
  ctx: CmsOpContext,
  transaction: StorageOps,
  resolver: ResolveAccess,
  action: "list" | "save",
) {
  const { request, session, actor } = ctx;
  if (
    !request ||
    !["api", "human"].includes(actor) ||
    session.agent ||
    !session.isAuthenticated ||
    !session.user ||
    !session.role ||
    session.scope?.apiKeyId ||
    (session.scope?.collections && !session.scope.collections.includes(collection))
  ) {
    throw new CmsError("Seller coupon access is required.", "FORBIDDEN");
  }
  const parsed = scopeSchema.safeParse(await resolver({ request, session, transaction, action }));
  if (!parsed.success) {
    throw new CmsError("Seller coupon access is required.", "FORBIDDEN");
  }
  return parsed.data;
}

function ownsCoupon(doc: { marketplaceSeller?: unknown }, scope: z.infer<typeof scopeSchema>) {
  const saved = scopeSchema.safeParse(doc.marketplaceSeller);
  return (
    saved.success &&
    saved.data.marketplaceId === scope.marketplaceId &&
    saved.data.sellerId === scope.sellerId
  );
}

const projection = terms.extend({ code: z.string(), _revision: z.int().positive() });

export function marketplaceSellerCouponOps(
  resolveAccess: ResolveAccess,
  sellerFreeShipping = false,
) {
  return [
    defineOp({
      name: "tancommerceListSellerCoupons",
      method: "GET",
      access: "public",
      description: "List coupons owned by the current authorized marketplace seller.",
      input: z.strictObject({ offset: z.int().nonnegative().max(100_000).default(0) }),
      async run(input, ctx) {
        const { offset } = z.object({ offset: z.int().nonnegative() }).parse(input);
        const storage = await getCheckoutStorage();
        return storage.transaction(async (tx) => {
          const scope = await resolveScope(ctx, tx, resolveAccess, "list");
          const limit = 25;
          const page = await tx.queryDocuments({
            collections: [collection],
            where: [
              {
                field: "marketplaceSeller.marketplaceId",
                value: scope.marketplaceId,
                scalar: true,
              },
              { field: "marketplaceSeller.sellerId", value: scope.sellerId, scalar: true },
            ],
            sort: { field: "id", dir: "asc" },
            limit: limit + 1,
            offset,
          });
          const items = page.items.slice(0, limit).flatMap(({ id: couponId, doc, deletedAt }) => {
            if (deletedAt || !ownsCoupon(doc, scope)) {
              return [];
            }
            const parsed = projection.safeParse(doc);
            if (!parsed.success) {
              return [];
            }
            const { _revision: revision, ...coupon } = parsed.data;
            return [{ couponId, revision, ...coupon }];
          });
          return {
            items,
            ...(sellerFreeShipping ? { sellerFreeShipping: true as const } : null),
            nextOffset:
              page.items.length > limit && offset + limit <= 100_000 ? offset + limit : null,
          };
        });
      },
    }),
    defineOp({
      name: "tancommerceSaveSellerCoupon",
      method: "POST",
      access: "public",
      description: "Create or update a merchandise coupon owned by the current marketplace seller.",
      input: saveInput,
      async run(input, ctx) {
        const { couponId, revision, code, ...coupon } = saveInput.parse(input);
        if (
          (coupon.discountType === "percent" && coupon.amount > 10_000) ||
          (coupon.discountType !== "percent" && coupon.amount > 0 && !coupon.currency) ||
          (coupon.freeShipping && !sellerFreeShipping) ||
          (coupon.amount === 0 && !coupon.freeShipping) ||
          (coupon.startsAt &&
            coupon.expiresAt &&
            Date.parse(coupon.startsAt) > Date.parse(coupon.expiresAt))
        ) {
          throw new CmsError("Enter valid coupon terms and dates.", "BAD_REQUEST");
        }
        const storage = await getCheckoutStorage();
        return storage.transaction(async (tx) => {
          const scope = await resolveScope(ctx, tx, resolveAccess, "save");
          const current = couponId ? await tx.getDocument(collection, couponId) : null;
          if (couponId && (!current || current.deletedAt || !ownsCoupon(current.doc, scope))) {
            throw new CmsError("Coupon not found.", "NOT_FOUND");
          }
          if (current && (current.doc.code !== code || current.doc._revision !== revision)) {
            throw new CmsError("The coupon code or revision changed.", "CONFLICT");
          }
          const savedId = couponId ?? randomUUID();
          await commitDocument(
            collection,
            savedId,
            {
              ...current?.doc,
              ...coupon,
              code,
              currency: coupon.currency ?? "",
              startsAt: coupon.startsAt ?? "",
              expiresAt: coupon.expiresAt ?? "",
              marketplaceSeller: scope,
              published: false,
            },
            {
              ctx: context,
              actor: ctx.session.user?.id,
              expectedRevision: revision ?? 0,
              expectedPendingVersion: 0,
            },
          );
          const saved = await tx.getDocument(collection, savedId);
          return { couponId: savedId, revision: projection.parse(saved?.doc)._revision };
        });
      },
    }),
  ] as const;
}
