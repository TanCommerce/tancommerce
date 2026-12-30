import { createHash } from "node:crypto";
import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { z } from "zod";
import { catalogCurrencies } from "./collections/index.ts";
import { loadSellingCountries, requireSellingCountry } from "./store-selling-countries.ts";
import { shippingContinentForCountryCode } from "./shipping-zone-continents.ts";
import { resolveCatalogVariation } from "./catalog.ts";
import { cartId, loadCatalogSelection } from "./cart-store.ts";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { checkoutDestinationSchema } from "./checkout-destination.ts";
import { priceCheckoutCart } from "./checkout-quote.ts";
import { confirmCheckout } from "./checkout-store.ts";
import { requirePosCatalogStaff } from "./pos-catalog.ts";
import type {
  CheckoutFee,
  PointOfSaleOptions,
  PosStaffAction,
  TanCommerceOptions,
} from "./types.ts";
import { isCanonicalTaxClass } from "./tax-class.ts";
import { variationTermIdsSchema } from "./variation-selection-schema.ts";

function couponShopperUnavailable() {
  return new CmsError("Verified POS coupon shopper is unavailable.", "CONFLICT", {
    reason: "POS_COUPON_IDENTITY_UNAVAILABLE",
  });
}

const inputSchema = z.strictObject({
  locationId: z.string().trim().min(1).max(200),
  items: z
    .array(
      z.strictObject({
        variantId: z.string().min(1).max(200),
        quantity: z.int().positive().safe(),
        attributeTermIds: variationTermIdsSchema.optional(),
      }),
    )
    .max(100)
    .refine(
      (items) => new Set(items.map(({ variantId }) => variantId)).size === items.length,
      "Each variant may appear only once.",
    ),
  shopperReference: z.string().trim().min(1).max(200).optional(),
  couponCodes: z.array(z.string().trim().min(1).max(64)).max(10).default([]),
  customAmounts: z
    .array(
      z.strictObject({
        amount: z.int().positive().safe(),
        name: z
          .string()
          .trim()
          .min(1)
          .max(160)
          .refine((value) => !/\p{Cc}/u.test(value))
          .default("Custom amount"),
        taxable: z.boolean().default(false),
      }),
    )
    .max(10)
    .default([]),
});

async function resolvePosLocation(
  locationId: string,
  context: CmsOpContext,
  config: PointOfSaleOptions,
  action: PosStaffAction,
) {
  await requirePosCatalogStaff(context, config, action, locationId);
  const { request, session } = context;
  if (!request || !session.user?.id || session.user.id.length > 200) {
    throw new CmsError("POS staff access is required.", "FORBIDDEN");
  }
  const location = checkoutDestinationSchema.safeParse(
    await config.resolveLocation({ request, session, locationId }),
  );
  if (!location.success) {
    throw new CmsError("POS location is unavailable for this staff member.", "FORBIDDEN");
  }
  if (!shippingContinentForCountryCode(location.data.country)) {
    throw new CmsError("POS country is unsupported.", "CONFLICT", {
      reason: "POS_COUNTRY_UNSUPPORTED",
    });
  }
  requireSellingCountry(await loadSellingCountries(), location.data.country);
  const currency = z.enum(catalogCurrencies).safeParse(
    await config.resolveCashCurrency({
      request,
      session,
      locationId,
      country: location.data.country,
    }),
  );
  if (!currency.success) {
    throw new CmsError("Cash is unavailable at this POS location.", "CONFLICT", {
      reason: "POS_CASH_UNSUPPORTED",
    });
  }
  return { request, session, location: location.data, currency: currency.data };
}

async function resolvePosCart(
  input: z.infer<typeof inputSchema>,
  storeKey: string,
  context: CmsOpContext,
  config: PointOfSaleOptions,
  action: "quote" | "cash_sale",
) {
  const { request, session, location, currency } = await resolvePosLocation(
    input.locationId,
    context,
    config,
    action,
  );
  if (!session.user?.id) {
    throw new CmsError("POS staff access is required.", "FORBIDDEN");
  }
  if (!input.items.length && !input.customAmounts.length) {
    throw new CmsError("Add a product or custom amount before checkout.", "CONFLICT");
  }
  if (!input.items.length && input.couponCodes.length) {
    throw new CmsError("Coupons do not apply to custom amounts.", "CONFLICT", {
      reason: "POS_CUSTOM_AMOUNT_COUPON_UNSUPPORTED",
    });
  }
  if (input.customAmounts.length) {
    await requirePosCatalogStaff(context, config, "custom_amount", input.locationId);
    if (!config.resolveCustomAmounts) {
      throw new CmsError("Custom amounts are unavailable at this location.", "CONFLICT", {
        reason: "POS_CUSTOM_AMOUNT_UNAVAILABLE",
      });
    }
  }
  if (input.shopperReference) {
    if (!input.couponCodes.length || !config.resolveCouponShopper) {
      throw new CmsError("Verified POS coupon shopper is unavailable.", "CONFLICT", {
        reason: "POS_COUPON_IDENTITY_UNAVAILABLE",
      });
    }
    await requirePosCatalogStaff(context, config, "coupon_shopper", input.locationId);
  }
  const resolveCouponShopper = input.shopperReference
    ? async (transaction?: StorageOps) => {
        let result: unknown;
        try {
          result = await config.resolveCouponShopper?.({
            request,
            session,
            locationId: input.locationId,
            reference: input.shopperReference!,
            transaction,
          });
        } catch {
          throw couponShopperUnavailable();
        }
        const verified = z
          .object({
            owner: z
              .string()
              .min(1)
              .max(512)
              .refine((value) => value.trim().length > 0),
            billingEmail: z.email().max(254).optional(),
          })
          .safeParse(result);
        if (!verified.success) {
          throw couponShopperUnavailable();
        }
        return {
          key: cartId(storeKey, verified.data.owner),
          billingEmail: verified.data.billingEmail,
        };
      }
    : undefined;
  const resolveCustomAmounts = input.customAmounts.length
    ? async (hostFees: ReadonlyArray<CheckoutFee>) => {
        let result: Awaited<ReturnType<NonNullable<PointOfSaleOptions["resolveCustomAmounts"]>>>;
        try {
          result =
            (await config.resolveCustomAmounts?.({
              request,
              session,
              locationId: input.locationId,
              destination: location,
              currency,
              hostFees: hostFees.map((fee) => ({
                ...fee,
                taxes: fee.taxes.map((tax) => ({ ...tax })),
              })),
              charges: input.customAmounts.map(({ amount, taxable }) => ({ amount, taxable })),
            })) ?? null;
        } catch {
          throw new CmsError("Custom amount tax policy is unavailable.", "CONFLICT", {
            reason: "POS_CUSTOM_AMOUNT_TAX_UNAVAILABLE",
          });
        }
        const policy = z
          .strictObject({
            charges: z
              .array(
                z.strictObject({
                  taxClass: z.string().refine(isCanonicalTaxClass).nullable(),
                  taxes: z
                    .array(
                      z.strictObject({
                        rateId: z.union([z.string().min(1).max(200), z.int().positive().safe()]),
                        amount: z.int().nonnegative().safe(),
                      }),
                    )
                    .max(100),
                }),
              )
              .max(10),
            hostFeeTaxes: z
              .array(
                z.strictObject({
                  id: z.string().min(1).max(200),
                  taxes: z
                    .array(
                      z.strictObject({
                        rateId: z.union([z.string().min(1).max(200), z.int().positive().safe()]),
                        amount: z.int().nonnegative().safe(),
                      }),
                    )
                    .max(100),
                }),
              )
              .max(100)
              .optional(),
            version: z.string().min(1).max(512),
          })
          .safeParse(result);
        if (!policy.success || policy.data.charges.length !== input.customAmounts.length) {
          throw new CmsError("Custom amount tax policy is unavailable.", "CONFLICT", {
            reason: "POS_CUSTOM_AMOUNT_TAX_UNAVAILABLE",
          });
        }
        const fees = input.customAmounts.map((charge, index) => {
          const resolved = policy.data.charges[index];
          if (
            !resolved ||
            (charge.taxable
              ? resolved.taxClass === null
              : resolved.taxClass !== null || resolved.taxes.length !== 0) ||
            new Set(resolved.taxes.map(({ rateId }) => String(rateId))).size !==
              resolved.taxes.length
          ) {
            throw new CmsError("Custom amount tax policy is unavailable.", "CONFLICT", {
              reason: "POS_CUSTOM_AMOUNT_TAX_UNAVAILABLE",
            });
          }
          const tax = resolved.taxes.reduce((sum, entry) => sum + BigInt(entry.amount), 0n);
          const gross = BigInt(charge.amount) + tax;
          if (gross > BigInt(Number.MAX_SAFE_INTEGER)) {
            throw new CmsError("Custom amount exceeds the supported range.", "CONFLICT");
          }
          return {
            id: `pos_custom_${index + 1}`,
            name: charge.name,
            amount: charge.amount,
            taxable: charge.taxable,
            taxClass: resolved.taxClass,
            taxes: resolved.taxes,
            taxAmount: Number(tax),
            grossAmount: Number(gross),
          };
        });
        return {
          fees,
          ...(policy.data.hostFeeTaxes ? { hostFeeTaxes: policy.data.hostFeeTaxes } : null),
          version: policy.data.version,
        };
      }
    : undefined;
  const cashierId = session.user.id;
  const owner = JSON.stringify(["pos", cashierId, input.locationId]);
  async function loadCart() {
    const items = await Promise.all(
      input.items.map(async ({ variantId, quantity, attributeTermIds }) => {
        const { item } = await loadCatalogSelection(variantId, quantity, { attributeTermIds });
        if (attributeTermIds) {
          const match = await resolveCatalogVariation(item.productId, attributeTermIds);
          if (!match || match.id !== variantId) {
            throw new CmsError("This POS variation selection is unavailable.", "CONFLICT", {
              reason: "POS_VARIATION_UNAVAILABLE",
            });
          }
        }
        return item;
      }),
    );
    return {
      items,
      couponCodes: input.couponCodes,
      billingDestination: location,
      checkoutDestination: location,
      revision: 0,
    };
  }
  return {
    request,
    cashierId,
    owner,
    loadCart,
    currency,
    resolveCustomAmounts,
    resolveCouponShopper,
  };
}

export function posQuoteOps(
  storeKey: string,
  config: PointOfSaleOptions,
  validationExtensions: TanCommerceOptions["validationExtensions"],
) {
  return [
    defineOp({
      name: "tancommerceGetPosCapabilities",
      method: "GET",
      access: "public",
      description: "Describe the online cash tender supported at an authorized POS location.",
      input: z.strictObject({ locationId: z.string().trim().min(1).max(200) }),
      async run(input, context) {
        const { location, currency } = await resolvePosLocation(
          input.locationId,
          context,
          config,
          "capabilities",
        );
        return {
          country: location.country,
          cashCurrency: currency,
          connectivity: "online_required" as const,
          tenders: {
            cash: { supported: true as const },
            card: { supported: false as const, reason: "POS_CARD_UNSUPPORTED" as const },
          },
          customAmounts: { supported: Boolean(config.resolveCustomAmounts) },
          printing: "host_managed" as const,
        };
      },
    }),
    defineOp({
      name: "tancommerceQuotePosCart",
      method: "POST",
      access: "public",
      description: "Quote an in-person cart using an authorized location and server-owned pricing.",
      input: inputSchema,
      async run(input, context) {
        const { request, owner, loadCart, currency, resolveCustomAmounts, resolveCouponShopper } =
          await resolvePosCart(input, storeKey, context, config, "quote");
        const { quote } = await priceCheckoutCart(storeKey, owner, await loadCart(), {
          request,
          pointOfSale: {
            currency,
            ...(resolveCustomAmounts ? { resolveCustomAmounts } : null),
            ...(resolveCouponShopper ? { resolveCouponShopper } : null),
          },
          resolveAdjustments: config.resolveAdjustments,
          resolveCouponPricing: config.resolveCouponPricing,
          validationExtensions,
        });
        return quote;
      },
    }),
    defineOp({
      name: "tancommerceCompletePosCashSale",
      method: "POST",
      access: "public",
      description: "Complete a reviewed in-person sale with cash received by authorized staff.",
      input: inputSchema.extend({
        quoteVersion: z.hash("sha256"),
        requestId: z.uuid(),
        cashReceived: z.int().nonnegative().safe(),
        receiptEmail: z.string().trim().pipe(z.email().max(254)).optional(),
      }),
      async run(input, context) {
        const {
          request,
          cashierId,
          owner,
          loadCart,
          currency,
          resolveCustomAmounts,
          resolveCouponShopper,
        } = await resolvePosCart(input, storeKey, context, config, "cash_sale");
        const result = await confirmCheckout(
          storeKey,
          owner,
          input.quoteVersion,
          input.requestId,
          {
            request,
            pointOfSale: {
              currency,
              ...(resolveCustomAmounts ? { resolveCustomAmounts } : null),
              ...(resolveCouponShopper ? { resolveCouponShopper } : null),
            },
            resolveAdjustments: config.resolveAdjustments,
            resolveCouponPricing: config.resolveCouponPricing,
            validationExtensions,
          },
          undefined,
          input.receiptEmail,
          undefined,
          {
            locationId: input.locationId,
            cashierId,
            receivedAmount: input.cashReceived,
            requestFingerprint: createHash("sha256")
              .update(
                JSON.stringify([
                  input.locationId,
                  input.items,
                  input.couponCodes,
                  input.receiptEmail ?? null,
                  ...(input.shopperReference
                    ? [["shopper_reference", input.shopperReference]]
                    : []),
                  ...(input.customAmounts.length ? [input.customAmounts] : []),
                ]),
              )
              .digest("hex"),
            loadCart,
          },
        );
        if (result.status !== "completed" || result.payableAmount === undefined) {
          throw new CmsError("POS cash completion could not be confirmed.", "INTERNAL");
        }
        return {
          ...result,
          cashReceived: input.cashReceived,
          changeAmount: input.cashReceived - result.payableAmount,
        };
      },
    }),
  ] as const;
}
