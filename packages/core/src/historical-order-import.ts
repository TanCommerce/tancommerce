import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { z } from "zod";
import { STAFF_ROLES } from "./access.ts";
import { cartId } from "./cart-store.ts";
import { isValidCouponCode, normalizeCouponCode } from "./coupon-code.ts";
import {
  catalogCurrencies,
  orderCollection,
  productCollection,
  productVariantCollection,
} from "./collections/index.ts";
import { isCanonicalTaxClass } from "./tax-class.ts";
import {
  buildHistoricalTaxBreakdown,
  historicalShippingTaxSchema,
} from "./historical-order-tax.ts";
import { buildHistoricalDiscount } from "./historical-order-discount.ts";
import {
  historicalFeesSchema,
  historicalFeeSnapshot,
  historicalTaxedFeesSchema,
  historicalTaxedFeeSnapshot,
} from "./historical-order-fees.ts";
import type { OrderAdministrationConfig } from "./types.ts";

const key = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
const amount = z.int().nonnegative().safe();
const timestamp = z.iso
  .datetime({ offset: false })
  .refine((value) => Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value);
const accountSchema = z.strictObject({
  sourceCustomerId: z.int().positive().safe(),
  targetCustomerId: z
    .string()
    .min(1)
    .max(256)
    .refine((value) => value === value.trim()),
  shopperOwner: z
    .string()
    .min(1)
    .max(512)
    .refine((value) => value === value.trim()),
});
const orderSchema = z.strictObject({
  sourceId: z.int().positive().safe(),
  placedAt: timestamp,
  currency: z.enum(catalogCurrencies),
  customerEmail: z.email().max(254).optional(),
  items: z
    .array(
      z.strictObject({
        variantId: z.string().min(1).max(200),
        quantity: z.int().positive().safe(),
        unitAmount: amount,
      }),
    )
    .min(1)
    .max(500),
});
const shippingSchema = z.strictObject({
  methodId: key,
  methodTitle: z.string().trim().min(1).max(160),
  instanceId: z.string().regex(/^\d{1,16}$/),
  amount: amount.positive(),
});
const taxSchema = z.strictObject({
  lines: z
    .array(
      z.strictObject({
        variantId: z.string().min(1).max(200),
        taxClass: z.string().refine(isCanonicalTaxClass),
        taxes: z.array(z.strictObject({ rateId: key, amount: amount.positive() })).max(100),
      }),
    )
    .min(1)
    .max(500),
});
const shippingTaxSchema = taxSchema.extend({ shipping: historicalShippingTaxSchema.optional() });
const discountSchema = z.strictObject({
  code: z
    .string()
    .refine((value) => isValidCouponCode(value) && normalizeCouponCode(value) === value),
  discountType: z.enum(["percent", "fixed_product", "fixed_cart"]),
  ruleRevision: z.int().positive().safe(),
  lineDiscounts: z
    .array(z.strictObject({ variantId: z.string().min(1).max(200), amount }))
    .min(1)
    .max(500),
});
const batch = <T extends z.ZodType>(order: T) =>
  z.strictObject({
    sourceKey: key,
    orders: z.array(order).min(1).max(100),
    apply: z.boolean().default(false),
  });
const guestInput = batch(orderSchema).refine(
  (input) => input.orders.reduce((total, order) => total + order.items.length, 0) <= 500,
  "Import at most 500 order lines per batch.",
);
const accountInput = batch(orderSchema.extend({ account: accountSchema })).refine(
  (input) => input.orders.reduce((total, order) => total + order.items.length, 0) <= 500,
  "Import at most 500 order lines per batch.",
);
const adjustedTaxedFeesInput = batch(
  orderSchema
    .extend({
      account: accountSchema.nullable(),
      taxedFees: historicalTaxedFeesSchema,
      shipping: shippingSchema.optional(),
      tax: shippingTaxSchema.optional(),
      discount: discountSchema.optional(),
    })
    .refine(
      (order) => Boolean(order.shipping || order.tax || order.discount),
      "An additional adjustment is required.",
    ),
).refine(
  (input) => input.orders.reduce((total, order) => total + order.items.length, 0) <= 500,
  "Import at most 500 order lines per batch.",
);
const taxedFeesInput = batch(
  orderSchema.extend({ account: accountSchema.nullable(), taxedFees: historicalTaxedFeesSchema }),
).refine(
  (input) => input.orders.reduce((total, order) => total + order.items.length, 0) <= 500,
  "Import at most 500 order lines per batch.",
);
const feesInput = batch(
  orderSchema.extend({
    account: accountSchema.nullable(),
    fees: historicalFeesSchema,
    shipping: shippingSchema.optional(),
  }),
).refine(
  (input) => input.orders.reduce((total, order) => total + order.items.length, 0) <= 500,
  "Import at most 500 order lines per batch.",
);
const shippingInput = batch(
  orderSchema.extend({
    account: accountSchema.nullable(),
    shipping: shippingSchema,
  }),
).refine(
  (input) => input.orders.reduce((total, order) => total + order.items.length, 0) <= 500,
  "Import at most 500 order lines per batch.",
);
const taxInput = batch(
  orderSchema.extend({ account: accountSchema.nullable(), tax: taxSchema }),
).refine(
  (input) => input.orders.reduce((total, order) => total + order.items.length, 0) <= 500,
  "Import at most 500 order lines per batch.",
);
const discountInput = batch(
  orderSchema.extend({ account: accountSchema.nullable(), discount: discountSchema }),
).refine(
  (input) => input.orders.reduce((total, order) => total + order.items.length, 0) <= 500,
  "Import at most 500 order lines per batch.",
);
const discountTaxInput = batch(
  orderSchema.extend({
    account: accountSchema.nullable(),
    discount: discountSchema,
    tax: taxSchema,
  }),
).refine(
  (input) => input.orders.reduce((total, order) => total + order.items.length, 0) <= 500,
  "Import at most 500 order lines per batch.",
);
const shippingAdjustedInput = batch(
  orderSchema
    .extend({
      account: accountSchema.nullable(),
      shipping: shippingSchema,
      discount: discountSchema.optional(),
      tax: shippingTaxSchema.optional(),
    })
    .refine((order) => Boolean(order.discount || order.tax), "A coupon or tax is required."),
).refine(
  (input) => input.orders.reduce((total, order) => total + order.items.length, 0) <= 500,
  "Import at most 500 order lines per batch.",
);
type ImportOrder = z.infer<typeof orderSchema> & {
  account?: z.infer<typeof accountSchema> | null;
  taxedFees?: z.infer<typeof historicalTaxedFeesSchema>;
  fees?: z.infer<typeof historicalFeesSchema>;
  shipping?: z.infer<typeof shippingSchema>;
  tax?: z.infer<typeof shippingTaxSchema>;
  discount?: z.infer<typeof discountSchema>;
};

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

async function importOrders(
  input: { sourceKey: string; orders: Array<ImportOrder>; apply: boolean },
  context: CmsOpContext,
  authorize: (
    input: Parameters<NonNullable<OrderAdministrationConfig["authorizeMigration"]>>[0] & {
      account: z.infer<typeof accountSchema> | null;
      shipping: z.infer<typeof shippingSchema> | null;
      tax: z.infer<typeof shippingTaxSchema> | null;
      discount: z.infer<typeof discountSchema> | null;
      taxedFees: z.infer<typeof historicalTaxedFeesSchema> | null;
      fees: z.infer<typeof historicalFeesSchema> | null;
      placedAt: string;
      currency: string;
      customerEmail?: string;
      items: Array<{ variantId: string; quantity: number; unitAmount: number }>;
    },
  ) => boolean | Promise<boolean>,
  storeId: string,
) {
  const { request, session } = context;
  if (
    !request ||
    !["api", "human"].includes(context.actor) ||
    session.agent ||
    !session.isAuthenticated ||
    !session.user?.id ||
    !STAFF_ROLES.some((role) => role === session.role) ||
    !session.permissions.includes("content.publish") ||
    session.scope?.apiKeyId ||
    session.scope?.collections
  ) {
    throw new CmsError("Historical order import requires authorized staff.", "FORBIDDEN");
  }
  const actor = session.user.id;
  const { getCheckoutStorage } = await import("./checkout-store.ts");
  const { commitDocument, systemContext } = await import("@tanstack/cms-core/server");
  const storage = await getCheckoutStorage();
  return storage.transaction(async (tx) => {
    if (!tx.lockCollection) {
      throw new CmsError("Collection locks are required.", "NOT_CONFIGURED");
    }
    await tx.lockCollection(productCollection.name);
    await tx.lockCollection(productVariantCollection.name);
    await tx.lockCollection(orderCollection.name);
    const seen = new Set<number>();
    const plans = [];
    for (const order of input.orders) {
      if (
        seen.has(order.sourceId) ||
        new Set(order.items.map((item) => item.variantId)).size !== order.items.length
      ) {
        throw new CmsError("Duplicate historical order or variant.", "CONFLICT");
      }
      seen.add(order.sourceId);
      const id = "migration-order-" + digest([storeId, input.sourceKey, order.sourceId]);
      if (
        (await authorize({
          session,
          request,
          transaction: tx,
          sourceKey: input.sourceKey,
          sourceOrderId: order.sourceId,
          orderId: id,
          variantIds: order.items.map((item) => item.variantId),
          account: order.account ?? null,
          shipping: order.shipping ?? null,
          tax: order.tax ?? null,
          discount: order.discount ?? null,
          taxedFees: order.taxedFees ?? null,
          fees: order.fees ?? null,
          placedAt: order.placedAt,
          currency: order.currency,
          ...(order.customerEmail ? { customerEmail: order.customerEmail } : null),
          items: order.items,
        })) !== true
      ) {
        throw new CmsError("Historical order import is not authorized.", "FORBIDDEN");
      }
      let total = 0n;
      const items = [];
      for (const item of order.items) {
        const variant = await tx.getDocument(productVariantCollection.name, item.variantId);
        const productId = z.string().min(1).max(256).safeParse(variant?.doc.product);
        if (!variant || variant.deletedAt || !productId.success) {
          throw new CmsError("Unknown historical variant.", "CONFLICT");
        }
        const product = await tx.getDocument(productCollection.name, productId.data);
        if (!product || product.deletedAt) {
          throw new CmsError("Unknown historical product.", "CONFLICT");
        }
        items.push({ ...item, productId: productId.data });
        total += BigInt(item.quantity) * BigInt(item.unitAmount);
      }
      const subtotal = total;
      if (subtotal > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new CmsError("Historical subtotal exceeds supported bounds.", "CONFLICT");
      }
      const { discounts, discountAmount } = buildHistoricalDiscount(items, order.discount);
      const taxBreakdown = order.tax
        ? buildHistoricalTaxBreakdown(
            items,
            order.tax,
            discounts,
            order.tax.shipping ? order.shipping?.amount : 0,
          )
        : undefined;
      const taxedFeeSnapshot = order.taxedFees
        ? historicalTaxedFeeSnapshot(items, order.taxedFees, {
            discounts,
            shippingAmount: order.shipping?.amount,
            taxBreakdown,
          })
        : undefined;
      const taxAmount = BigInt(taxBreakdown?.taxAmount ?? 0) + (taxedFeeSnapshot?.tax ?? 0n);
      const feeSnapshot = order.fees ? historicalFeeSnapshot(order.fees) : undefined;
      total +=
        BigInt(order.shipping?.amount ?? 0) +
        taxAmount -
        discountAmount +
        (feeSnapshot?.total ?? 0n) +
        (taxedFeeSnapshot?.net ?? 0n);
      if (total > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new CmsError("Historical order total exceeds supported bounds.", "CONFLICT");
      }
      const identity = {
        sourceKey: input.sourceKey,
        sourceOrderId: order.sourceId,
        ...(order.account
          ? {
              sourceCustomerId: order.account.sourceCustomerId,
              targetCustomerId: order.account.targetCustomerId,
            }
          : null),
        fingerprint: digest(order),
      };
      const document = {
        checkoutAttemptId: id,
        orderNumber: "WC-" + id.slice(-16),
        placedAt: order.placedAt,
        currency: order.currency,
        ...(order.customerEmail ? { customerEmail: order.customerEmail } : null),
        ...(order.account
          ? {
              shopperKind: "account",
              migrationShopperKey: cartId(storeId, order.account.shopperOwner),
            }
          : null),
        amount: Number(total),
        items,
        pricingSnapshot: {
          currency: order.currency,
          subtotal: Number(subtotal),
          adjustments: {
            shipping: order.shipping?.amount ?? 0,
            discount: Number(discountAmount),
            tax: Number(taxAmount),
            ...(feeSnapshot ? { fees: feeSnapshot.fees } : null),
            ...(taxedFeeSnapshot
              ? { fees: taxedFeeSnapshot.fees, taxBreakdown: taxedFeeSnapshot.taxBreakdown }
              : null),
            ...(taxBreakdown && !taxedFeeSnapshot ? { taxBreakdown } : null),
          },
          payableAmount: Number(total),
          ...(order.discount
            ? {
                coupon: {
                  ...order.discount,
                  discount: Number(discountAmount),
                  freeShipping: false,
                },
              }
            : null),
        },
        ...(order.shipping ? { historicalShipping: order.shipping } : null),
        status: "pending",
        paymentStatus: "unpaid",
        fulfillmentStatus: "exception",
        migrationIdentity: identity,
        published: false,
      };
      const existing = await tx.getDocument(orderCollection.name, id);
      if (
        existing &&
        (existing.deletedAt ||
          existing.doc._revision !== 1 ||
          !isDeepStrictEqual(existing.doc.migrationIdentity, identity) ||
          !isDeepStrictEqual(existing.doc.pricingSnapshot, document.pricingSnapshot) ||
          !isDeepStrictEqual(
            isDeepStrictEqual(existing.doc.historicalShipping, {})
              ? null
              : (existing.doc.historicalShipping ?? null),
            document.historicalShipping ?? null,
          ) ||
          (existing.doc.migrationShopperKey || null) !== (document.migrationShopperKey || null))
      ) {
        throw new CmsError("Historical order changed. Reconcile it before retrying.", "CONFLICT");
      }
      plans.push({ id, document, existing: Boolean(existing) });
    }
    if (input.apply) {
      for (const plan of plans) {
        if (plan.existing) {
          continue;
        }
        await commitDocument(orderCollection.name, plan.id, plan.document, {
          actor,
          ctx: systemContext("Import authorized unpaid historical orders"),
          expectedRevision: 0,
          expectedPendingVersion: 0,
          summary: "Imported unpaid historical order.",
        });
      }
    }
    return {
      status: input.apply ? "imported" : "ready",
      created: input.apply ? plans.filter((plan) => !plan.existing).length : 0,
      unchanged: plans.filter((plan) => plan.existing).length,
      mappings: plans.map((plan, index) => ({
        sourceId: input.orders[index].sourceId,
        orderId: plan.id,
      })),
    };
  });
}

/** Import unpaid orders only after the host grants source, catalog and account access. */
export function historicalOrderImportOps(config: OrderAdministrationConfig, storeId: string) {
  const adjustedTaxedFeesAuthorize = config.authorizeAdjustedTaxedFeesMigration;
  const taxedFeesAuthorize = config.authorizeTaxedFeesMigration;
  const shippingFeesAuthorize = config.authorizeShippingFeesMigration;
  const feesAuthorize = config.authorizeFeesMigration;
  const guestAuthorize = config.authorizeMigration;
  const accountAuthorize = config.authorizeAccountMigration;
  const shippingAuthorize = config.authorizeShippingMigration;
  const taxAuthorize = config.authorizeTaxMigration;
  const discountAuthorize = config.authorizeDiscountMigration;
  const discountTaxAuthorize = config.authorizeDiscountTaxMigration;
  const shippingAdjustedAuthorize = config.authorizeShippingAdjustedMigration;
  return [
    ...(adjustedTaxedFeesAuthorize
      ? [
          defineOp({
            name: "tancommerceImportHistoricalAdjustedTaxedFeeOrders",
            method: "POST",
            access: "public",
            description:
              "Import verified historical fee taxes with shipping, coupons or other exclusive taxes.",
            input: adjustedTaxedFeesInput,
            run: (input, context) =>
              importOrders(
                input,
                context,
                (grant) => {
                  if (!grant.taxedFees || !(grant.shipping || grant.tax || grant.discount)) {
                    return false;
                  }
                  const { shipping, tax, discount, ...base } = grant;
                  return adjustedTaxedFeesAuthorize({
                    ...base,
                    taxedFees: grant.taxedFees,
                    ...(shipping ? { shipping } : null),
                    ...(tax ? { tax } : null),
                    ...(discount ? { discount } : null),
                  });
                },
                storeId,
              ),
          }),
        ]
      : []),
    ...(taxedFeesAuthorize
      ? [
          defineOp({
            name: "tancommerceImportHistoricalTaxedFeeOrders",
            method: "POST",
            access: "public",
            description:
              "Import authorized unpaid orders with exclusive historical fee tax allocations.",
            input: taxedFeesInput,
            run: (input, context) =>
              importOrders(
                input,
                context,
                (grant) =>
                  grant.taxedFees
                    ? taxedFeesAuthorize({ ...grant, taxedFees: grant.taxedFees })
                    : false,
                storeId,
              ),
          }),
        ]
      : []),
    ...(feesAuthorize || shippingFeesAuthorize
      ? [
          defineOp({
            name: "tancommerceImportHistoricalFeeOrders",
            method: "POST",
            access: "public",
            description: "Import authorized unpaid orders with verified untaxed fees.",
            input: feesInput,
            run: (input, context) =>
              importOrders(
                input,
                context,
                (grant) => {
                  if (!grant.fees) {
                    return false;
                  }
                  if (grant.shipping) {
                    return (
                      shippingFeesAuthorize?.({
                        ...grant,
                        fees: grant.fees,
                        shipping: grant.shipping,
                      }) ?? false
                    );
                  }
                  return feesAuthorize?.({ ...grant, fees: grant.fees }) ?? false;
                },
                storeId,
              ),
          }),
        ]
      : []),
    ...(shippingAdjustedAuthorize
      ? [
          defineOp({
            name: "tancommerceImportHistoricalShippingAdjustedOrders",
            method: "POST",
            access: "public",
            description:
              "Import authorized unpaid orders with untaxed shipping and a coupon or line tax.",
            input: shippingAdjustedInput,
            run: (input, context) =>
              importOrders(
                input,
                context,
                (grant) => {
                  if (!grant.shipping || (!grant.discount && !grant.tax)) {
                    return false;
                  }
                  const { shipping, discount, tax, ...base } = grant;
                  return shippingAdjustedAuthorize({
                    ...base,
                    shipping,
                    ...(discount ? { discount } : null),
                    ...(tax ? { tax } : null),
                  });
                },
                storeId,
              ),
          }),
        ]
      : []),
    ...(guestAuthorize
      ? [
          defineOp({
            name: "tancommerceImportHistoricalGuestOrders",
            method: "POST",
            access: "public",
            description: "Preview or create authorized unpaid historical guest orders.",
            input: guestInput,
            run: (input, context) => importOrders(input, context, guestAuthorize, storeId),
          }),
        ]
      : []),
    ...(accountAuthorize
      ? [
          defineOp({
            name: "tancommerceImportHistoricalAccountOrders",
            method: "POST",
            access: "public",
            description:
              "Preview or create unpaid historical orders with host-verified account ownership.",
            input: accountInput,
            run: (input, context) =>
              importOrders(
                input,
                context,
                (grant) => {
                  if (!grant.account) {
                    return false;
                  }
                  return accountAuthorize({ ...grant, account: grant.account });
                },
                storeId,
              ),
          }),
        ]
      : []),
    ...(shippingAuthorize
      ? [
          defineOp({
            name: "tancommerceImportHistoricalShippingOrders",
            method: "POST",
            access: "public",
            description: "Import authorized unpaid orders with one verified shipping charge.",
            input: shippingInput,
            run: (input, context) =>
              importOrders(
                input,
                context,
                (grant) => {
                  if (!grant.shipping) {
                    return false;
                  }
                  return shippingAuthorize({ ...grant, shipping: grant.shipping });
                },
                storeId,
              ),
          }),
        ]
      : []),
    ...(taxAuthorize
      ? [
          defineOp({
            name: "tancommerceImportHistoricalTaxOrders",
            method: "POST",
            access: "public",
            description: "Import authorized unpaid orders with verified exclusive tax allocations.",
            input: taxInput,
            run: (input, context) =>
              importOrders(
                input,
                context,
                (grant) => {
                  if (!grant.tax) {
                    return false;
                  }
                  return taxAuthorize({ ...grant, tax: grant.tax });
                },
                storeId,
              ),
          }),
        ]
      : []),
    ...(discountAuthorize
      ? [
          defineOp({
            name: "tancommerceImportHistoricalDiscountOrders",
            method: "POST",
            access: "public",
            description: "Import authorized unpaid orders with one verified historical coupon.",
            input: discountInput,
            run: (input, context) =>
              importOrders(
                input,
                context,
                (grant) => {
                  if (!grant.discount) {
                    return false;
                  }
                  return discountAuthorize({ ...grant, discount: grant.discount });
                },
                storeId,
              ),
          }),
        ]
      : []),
    ...(discountTaxAuthorize
      ? [
          defineOp({
            name: "tancommerceImportHistoricalDiscountTaxOrders",
            method: "POST",
            access: "public",
            description:
              "Import authorized unpaid orders with verified coupon and exclusive tax allocations.",
            input: discountTaxInput,
            run: (input, context) =>
              importOrders(
                input,
                context,
                (grant) => {
                  if (!grant.discount || !grant.tax) {
                    return false;
                  }
                  return discountTaxAuthorize({
                    ...grant,
                    discount: grant.discount,
                    tax: grant.tax,
                  });
                },
                storeId,
              ),
          }),
        ]
      : []),
  ] as const;
}
