import { createHash } from "node:crypto";
import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { z } from "zod";
import { loadCatalogSelection } from "./cart-store.ts";
import { checkoutDestinationSchema } from "./checkout-destination.ts";
import { priceCheckoutCart } from "./checkout-quote.ts";
import { confirmCheckout } from "./checkout-store.ts";
import { requirePosCatalogStaff } from "./pos-catalog.ts";
import type { PointOfSaleOptions, TanCommerceOptions } from "./types.ts";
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

async function resolvePosCart(
  input: z.infer<typeof inputSchema>,
  context: CmsOpContext,
  config: PointOfSaleOptions,
) {
  await requirePosCatalogStaff(context);
  const { request, session } = context;
  if (!request || !session.user?.id || session.user.id.length > 200) {
    throw new CmsError("POS staff access is required.", "FORBIDDEN");
  }
  const location = checkoutDestinationSchema.safeParse(
    await config.resolveLocation({ request, session, locationId: input.locationId }),
  );
  if (!location.success) {
    throw new CmsError("POS location is unavailable for this staff member.", "FORBIDDEN");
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
      billingDestination: location.data,
      checkoutDestination: location.data,
      revision: 0,
    };
  }
  return { request, cashierId, owner, loadCart };
}

export function posQuoteOps(
  storeKey: string,
  config: PointOfSaleOptions,
  validationExtensions: TanCommerceOptions["validationExtensions"],
) {
  return [
    defineOp({
      name: "tancommerceQuotePosCart",
      method: "POST",
      access: "public",
      description: "Quote an in-person cart using an authorized location and server-owned pricing.",
      input: inputSchema,
      async run(input, context) {
        const { request, owner, loadCart } = await resolvePosCart(input, context, config);
        const { quote } = await priceCheckoutCart(storeKey, owner, await loadCart(), {
          request,
          pointOfSale: true,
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
        const { request, cashierId, owner, loadCart } = await resolvePosCart(
          input,
          context,
          config,
        );
        const result = await confirmCheckout(
          storeKey,
          owner,
          input.quoteVersion,
          input.requestId,
          {
            request,
            pointOfSale: true,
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
