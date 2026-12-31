import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { CmsError, defineOp } from "@tanstack/cms-core";
import { z } from "zod";
import { STAFF_ROLES } from "./access.ts";
import { cartId } from "./cart-store.ts";
import {
  catalogCurrencies,
  orderCollection,
  productCollection,
  productVariantCollection,
} from "./collections/index.ts";
import type { OrderAdministrationConfig } from "./types.ts";
import { isCanonicalTaxClass } from "./tax-class.ts";
import {
  buildHistoricalTaxBreakdown,
  historicalShippingTaxSchema,
} from "./historical-order-tax.ts";
import {
  historicalFeesSchema,
  historicalFeeSnapshot,
  historicalTaxedFeesSchema,
  historicalTaxedFeeSnapshot,
} from "./historical-order-fees.ts";
import { buildHistoricalDiscount } from "./historical-order-discount.ts";
import { isValidCouponCode, normalizeCouponCode } from "./coupon-code.ts";

const key = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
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
export const historicalPaymentSchema = z
  .strictObject({
    provider: key,
    reference: key,
    sourceMethod: key,
    sourceTransactionId: key,
    paidAt: timestamp,
    observedAt: timestamp,
    evidenceRef: key,
    capturedAmount: z.int().positive().safe(),
    currency: z.enum(catalogCurrencies),
  })
  .refine((payment) => payment.observedAt >= payment.paidAt, "Invalid observation time.");
export const historicalShippingSchema = z.strictObject({
  methodId: key,
  methodTitle: z.string().trim().min(1).max(160),
  instanceId: z.string().regex(/^\d{1,16}$/),
  amount: z.int().positive().safe(),
});
const discountSchema = z.strictObject({
  code: z
    .string()
    .refine((value) => isValidCouponCode(value) && normalizeCouponCode(value) === value),
  discountType: z.enum(["percent", "fixed_product", "fixed_cart"]),
  ruleRevision: z.int().positive().safe(),
  lineDiscounts: z
    .array(
      z.strictObject({
        variantId: z.string().min(1).max(200),
        amount: z.int().nonnegative().safe(),
      }),
    )
    .min(1)
    .max(500),
});
const taxSchema = z.strictObject({
  shipping: historicalShippingTaxSchema.optional(),
  lines: z
    .array(
      z.strictObject({
        variantId: z.string().min(1).max(200),
        taxClass: z.string().refine(isCanonicalTaxClass),
        taxes: z.array(z.strictObject({ rateId: key, amount: z.int().positive().safe() })).max(100),
      }),
    )
    .min(1)
    .max(500),
});
export const historicalRefundSchema = z
  .strictObject({
    sourceRefundId: z.int().positive().safe(),
    reference: key,
    evidenceRef: key,
    refundedAt: timestamp,
    observedAt: timestamp,
    amount: z.int().positive().safe(),
    currency: z.enum(catalogCurrencies),
  })
  .refine((refund) => refund.observedAt >= refund.refundedAt, "Invalid refund observation time.");
const orderSchema = z.strictObject({
  sourceId: z.int().positive().safe(),
  placedAt: timestamp,
  currency: z.enum(catalogCurrencies),
  customerEmail: z.email().max(254).optional(),
  account: accountSchema.nullable(),
  items: z
    .array(
      z.strictObject({
        variantId: z.string().min(1).max(200),
        quantity: z.int().positive().safe(),
        unitAmount: z.int().nonnegative().safe(),
      }),
    )
    .min(1)
    .max(500),
  payment: historicalPaymentSchema,
  shipping: historicalShippingSchema.optional(),
  tax: taxSchema.optional(),
  discount: discountSchema.optional(),
  refund: historicalRefundSchema.optional(),
  fees: historicalFeesSchema.optional(),
  taxedFees: historicalTaxedFeesSchema.optional(),
});
const inputSchema = z
  .strictObject({
    sourceKey: key,
    orders: z
      .array(
        orderSchema
          .refine(
            (order) => !order.fees || !(order.tax || order.discount),
            "Untaxed fees cannot be combined with tax or discounts.",
          )
          .refine(
            (order) => !order.taxedFees || !order.fees,
            "Taxed and untaxed fee imports cannot be combined.",
          ),
      )
      .min(1)
      .max(100),
    apply: z.boolean().default(false),
  })
  .refine(
    (input) => input.orders.reduce((count, order) => count + order.items.length, 0) <= 500,
    "Import at most 500 order lines per batch.",
  );

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function historicalRefundRequestId(value: unknown) {
  const hex = digest(value).slice(0, 32).split("");
  hex[12] = "4";
  hex[16] = "8";
  const text = hex.join("");
  return [
    text.slice(0, 8),
    text.slice(8, 12),
    text.slice(12, 16),
    text.slice(16, 20),
    text.slice(20),
  ].join("-");
}

/** Import independently verified, fully captured historical orders. */
export function historicalPaidOrderImportOps(config: OrderAdministrationConfig, storeId: string) {
  if (
    !config.authorizePaidUntaxedFeeRefundMigration &&
    !config.authorizePaidTaxedFeeRefundMigration &&
    !config.authorizePaidAdjustedTaxedFeesMigration &&
    !config.authorizePaidTaxedFeesMigration &&
    !config.authorizePaidShippingFeesMigration &&
    !config.authorizePaidFeesMigration &&
    !config.authorizePaidMigration &&
    !config.authorizePaidShippingMigration &&
    !config.authorizePaidTaxMigration &&
    !config.authorizePaidDiscountMigration &&
    !config.authorizePaidDiscountTaxMigration &&
    !config.authorizePaidRefundMigration &&
    !config.authorizePaidShippingRefundMigration &&
    !config.authorizePaidShippingAdjustedMigration &&
    !config.authorizePaidAdjustedRefundMigration
  ) {
    return [];
  }
  return [
    defineOp({
      name: "tancommerceImportHistoricalPaidOrders",
      method: "POST",
      access: "public",
      description: "Preview or import host-verified fully captured historical orders.",
      input: inputSchema,
      async run(input, context) {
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
          throw new CmsError(
            "Historical paid order import requires authorized staff.",
            "FORBIDDEN",
          );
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
          const payments = new Set<string>();
          const refundKeys = new Set<string>();
          const refundSourceKeys = new Set<string>();
          const plans = [];
          for (const order of input.orders) {
            const { payment } = order;
            if (order.tax?.shipping && !order.shipping) {
              throw new CmsError("Historical shipping tax requires shipping.", "CONFLICT");
            }
            const paymentKey = digest([storeId, payment.provider, payment.reference]);
            if (
              seen.has(order.sourceId) ||
              payments.has(paymentKey) ||
              new Set(order.items.map((item) => item.variantId)).size !== order.items.length ||
              payment.currency !== order.currency ||
              payment.paidAt < order.placedAt
            ) {
              throw new CmsError("Historical payment or order is inconsistent.", "CONFLICT");
            }
            seen.add(order.sourceId);
            payments.add(paymentKey);
            const id = "migration-order-" + digest([storeId, input.sourceKey, order.sourceId]);
            const grant = {
              session,
              request,
              transaction: tx,
              sourceKey: input.sourceKey,
              sourceOrderId: order.sourceId,
              orderId: id,
              variantIds: order.items.map((item) => item.variantId),
              placedAt: order.placedAt,
              currency: order.currency,
              ...(order.customerEmail ? { customerEmail: order.customerEmail } : null),
              items: order.items,
              account: order.account,
              payment,
            };
            if (
              order.refund &&
              (order.refund.currency !== order.currency ||
                order.refund.amount > payment.capturedAmount ||
                order.refund.reference === payment.reference ||
                order.refund.refundedAt < payment.paidAt)
            ) {
              throw new CmsError("Historical refund is inconsistent or adjusted.", "CONFLICT");
            }
            const allowed = order.taxedFees
              ? order.refund
                ? await config.authorizePaidTaxedFeeRefundMigration?.({
                    ...grant,
                    taxedFees: order.taxedFees,
                    refund: order.refund,
                    ...(order.shipping ? { shipping: order.shipping } : null),
                    ...(order.tax ? { tax: order.tax } : null),
                    ...(order.discount ? { discount: order.discount } : null),
                  })
                : order.shipping || order.tax || order.discount
                  ? await config.authorizePaidAdjustedTaxedFeesMigration?.({
                      ...grant,
                      taxedFees: order.taxedFees,
                      ...(order.shipping ? { shipping: order.shipping } : null),
                      ...(order.tax ? { tax: order.tax } : null),
                      ...(order.discount ? { discount: order.discount } : null),
                    })
                  : await config.authorizePaidTaxedFeesMigration?.({
                      ...grant,
                      taxedFees: order.taxedFees,
                    })
              : order.fees
                ? order.refund
                  ? await config.authorizePaidUntaxedFeeRefundMigration?.({
                      ...grant,
                      fees: order.fees,
                      refund: order.refund,
                      ...(order.shipping ? { shipping: order.shipping } : null),
                    })
                  : order.shipping
                    ? await config.authorizePaidShippingFeesMigration?.({
                        ...grant,
                        fees: order.fees,
                        shipping: order.shipping,
                      })
                    : await config.authorizePaidFeesMigration?.({ ...grant, fees: order.fees })
                : order.shipping && (order.tax || order.discount)
                  ? await config.authorizePaidShippingAdjustedMigration?.({
                      ...grant,
                      shipping: order.shipping,
                      ...(order.tax ? { tax: order.tax } : null),
                      ...(order.discount ? { discount: order.discount } : null),
                      ...(order.refund ? { refund: order.refund } : null),
                    })
                  : order.refund
                    ? order.tax || order.discount
                      ? await config.authorizePaidAdjustedRefundMigration?.({
                          ...grant,
                          refund: order.refund,
                          ...(order.tax ? { tax: order.tax } : null),
                          ...(order.discount ? { discount: order.discount } : null),
                        })
                      : order.shipping
                        ? await config.authorizePaidShippingRefundMigration?.({
                            ...grant,
                            refund: order.refund,
                            shipping: order.shipping,
                          })
                        : await config.authorizePaidRefundMigration?.({
                            ...grant,
                            refund: order.refund,
                          })
                    : order.discount && order.tax
                      ? await config.authorizePaidDiscountTaxMigration?.({
                          ...grant,
                          discount: order.discount,
                          tax: order.tax,
                        })
                      : order.discount
                        ? await config.authorizePaidDiscountMigration?.({
                            ...grant,
                            discount: order.discount,
                          })
                        : order.tax
                          ? await config.authorizePaidTaxMigration?.({ ...grant, tax: order.tax })
                          : order.shipping
                            ? await config.authorizePaidShippingMigration?.({
                                ...grant,
                                shipping: order.shipping,
                              })
                            : await config.authorizePaidMigration?.(grant);
            if (allowed !== true) {
              throw new CmsError("Historical paid order is not authorized.", "FORBIDDEN");
            }
            const matches = await tx.queryDocuments({
              collections: [orderCollection.name],
              includeDeleted: true,
              where: [{ field: "historicalPaymentKey", value: paymentKey, scalar: true }],
              limit: 2,
            });
            if (matches.items.some((item) => item.id !== id)) {
              throw new CmsError("Historical payment belongs to another order.", "CONFLICT");
            }
            let refundIdentity: { key: string; sourceKey: string } | undefined;
            if (order.refund) {
              refundIdentity = {
                key: digest([storeId, payment.provider, order.refund.reference]),
                sourceKey: digest([storeId, input.sourceKey, order.refund.sourceRefundId]),
              };
              if (
                refundKeys.has(refundIdentity.key) ||
                refundSourceKeys.has(refundIdentity.sourceKey)
              ) {
                throw new CmsError("Duplicate historical refund.", "CONFLICT");
              }
              refundKeys.add(refundIdentity.key);
              refundSourceKeys.add(refundIdentity.sourceKey);
              for (const [field, value] of [
                ["historicalRefundKey", refundIdentity.key],
                ["historicalRefundSourceKey", refundIdentity.sourceKey],
              ]) {
                const matches = await tx.queryDocuments({
                  collections: [orderCollection.name],
                  includeDeleted: true,
                  where: [{ field, value, scalar: true }],
                  limit: 2,
                });
                if (matches.items.some((item) => item.id !== id)) {
                  throw new CmsError("Historical refund belongs to another order.", "CONFLICT");
                }
              }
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
            const feeSnapshot = order.fees ? historicalFeeSnapshot(order.fees) : undefined;
            const taxedFeeSnapshot = order.taxedFees
              ? historicalTaxedFeeSnapshot(items, order.taxedFees, {
                  discounts,
                  shippingAmount: order.shipping?.amount,
                  taxBreakdown,
                })
              : undefined;
            total +=
              (feeSnapshot?.total ?? 0n) +
              (taxedFeeSnapshot?.net ?? 0n) +
              (taxedFeeSnapshot?.tax ?? 0n) +
              BigInt(order.shipping?.amount ?? 0) +
              BigInt(taxBreakdown?.taxAmount ?? 0) -
              discountAmount;
            if (total !== BigInt(payment.capturedAmount)) {
              throw new CmsError(
                "Historical captured amount does not match the order.",
                "CONFLICT",
              );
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
            const refundStatus = order.refund
              ? order.refund.amount === payment.capturedAmount
                ? "refunded"
                : "partially_refunded"
              : null;
            const refundRequestId = order.refund
              ? historicalRefundRequestId([storeId, input.sourceKey, order.refund.sourceRefundId])
              : null;
            const document = {
              checkoutAttemptId: id,
              orderNumber: "WC-" + id.slice(-16),
              placedAt: order.placedAt,
              paidAt: payment.paidAt,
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
                  tax: Number((taxedFeeSnapshot?.tax ?? 0n) + BigInt(taxBreakdown?.taxAmount ?? 0)),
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
              ...(order.refund && refundIdentity && refundRequestId
                ? {
                    historicalRefund: order.refund,
                    historicalRefundKey: refundIdentity.key,
                    historicalRefundSourceKey: refundIdentity.sourceKey,
                    refundedAmount: order.refund.amount,
                    refundLedger: {
                      orderId: id,
                      entries: [
                        {
                          requestId: refundRequestId,
                          digest: digest([id, order.refund]),
                          actor,
                          amount: order.refund.amount,
                          currency: order.currency,
                          method: "historical",
                          status: "recorded",
                          externalReference: order.refund.reference,
                          createdAt: Date.parse(order.refund.refundedAt),
                          refundedAt: Date.parse(order.refund.refundedAt),
                        },
                      ],
                    },
                  }
                : null),
              status: refundStatus ?? "paid",
              paymentStatus: refundStatus ?? "paid",
              fulfillmentStatus: "exception",
              historicalPayment: payment,
              historicalPaymentKey: paymentKey,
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
                !isDeepStrictEqual(existing.doc.historicalPayment, payment) ||
                !isDeepStrictEqual(
                  isDeepStrictEqual(existing.doc.historicalRefund, {})
                    ? null
                    : (existing.doc.historicalRefund ?? null),
                  order.refund ?? null,
                ) ||
                !isDeepStrictEqual(
                  isDeepStrictEqual(existing.doc.historicalShipping, {})
                    ? null
                    : (existing.doc.historicalShipping ?? null),
                  order.shipping ?? null,
                ) ||
                existing.doc.historicalPaymentKey !== paymentKey ||
                (existing.doc.migrationShopperKey || null) !==
                  (document.migrationShopperKey || null))
            ) {
              throw new CmsError(
                "Historical order changed. Reconcile it before retrying.",
                "CONFLICT",
              );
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
                ctx: systemContext("Import authorized captured historical orders"),
                expectedRevision: 0,
                expectedPendingVersion: 0,
                summary: "Imported captured historical order.",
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
      },
    }),
  ] as const;
}
