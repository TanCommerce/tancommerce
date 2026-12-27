import { createHash } from "node:crypto";
import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { z } from "zod";
import { catalogCurrencies } from "./collections/index.ts";
import { loadSellingCountries, requireSellingCountry } from "./store-selling-countries.ts";
import { shippingContinentForCountryCode } from "./shipping-zone-continents.ts";
import { loadCatalogSelection } from "./cart-store.ts";
import { checkoutDestinationSchema } from "./checkout-destination.ts";
import { priceCheckoutCart } from "./checkout-quote.ts";
import { confirmCheckout } from "./checkout-store.ts";
import { requirePosCatalogStaff } from "./pos-catalog.ts";
import type { PointOfSaleOptions, PosStaffAction, TanCommerceOptions } from "./types.ts";
import { variationTermIdsSchema } from "./variation-selection-schema.ts";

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
    .min(1)
    .max(100)
    .refine(
      (items) => new Set(items.map(({ variantId }) => variantId)).size === items.length,
      "Each variant may appear only once.",
    ),
  couponCodes: z.array(z.string().trim().min(1).max(64)).max(10).default([]),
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
  const cashierId = session.user.id;
  const owner = JSON.stringify(["pos", cashierId, input.locationId]);
  async function loadCart() {
    const items = await Promise.all(
      input.items.map(async ({ variantId, quantity, attributeTermIds }) => {
        const { item } = await loadCatalogSelection(variantId, quantity, { attributeTermIds });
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
  return { request, cashierId, owner, loadCart, currency };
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
        const { request, owner, loadCart, currency } = await resolvePosCart(
          input,
          context,
          config,
          "quote",
        );
        const { quote } = await priceCheckoutCart(storeKey, owner, await loadCart(), {
          request,
          pointOfSale: { currency },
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
        const { request, cashierId, owner, loadCart, currency } = await resolvePosCart(
          input,
          context,
          config,
          "cash_sale",
        );
        const result = await confirmCheckout(
          storeKey,
          owner,
          input.quoteVersion,
          input.requestId,
          {
            request,
            pointOfSale: { currency },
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
