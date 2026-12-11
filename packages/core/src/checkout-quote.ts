import { createHash } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { z } from "zod";
import { loadCatalogSelection, readOwnedCart } from "./cart-store.ts";
import type { CheckoutQuote, StripeCheckoutOptions } from "./types.ts";
import type { CommerceValidationExtension } from "./types.ts";
import { validateCommerce } from "./validation.ts";

export const checkoutAdjustmentsSchema = z.object({
  shipping: z.int().nonnegative(),
  discount: z.int().nonnegative(),
  tax: z.int().nonnegative(),
  shippingMethodId: z.string().min(1).optional(),
});

export type CheckoutPricing = {
  request: Request;
  resolveAdjustments?: StripeCheckoutOptions["resolveAdjustments"];
  validationExtensions?: Array<CommerceValidationExtension>;
};

export async function getCheckoutQuote(
  name: string,
  owner: string,
  pricing: CheckoutPricing,
): Promise<CheckoutQuote> {
  const cart = await readOwnedCart(name, owner);
  const { quote } = await priceCheckoutCart(name, owner, cart, pricing);
  return quote;
}

export async function priceCheckoutCart(
  name: string,
  owner: string,
  cart: Awaited<ReturnType<typeof readOwnedCart>>,
  { request, resolveAdjustments, validationExtensions }: CheckoutPricing,
): Promise<{ quote: CheckoutQuote; inventory: Map<string, number | null> }> {
  const selections = await Promise.all(
    cart.items.map(({ variantId, quantity }) => loadCatalogSelection(variantId, quantity)),
  );
  const items = selections.map(({ item }) => ({
    ...item,
    lineSubtotal: item.unitAmount * item.quantity,
  }));
  const currency = items[0]?.currency;
  if (!currency) {
    throw new CmsError("Add an item before starting checkout.", "CONFLICT");
  }
  const validationVersions = await validateCommerce(
    validationExtensions,
    "checkout",
    items,
    request,
  );

  let subtotal = 0;
  const priceChanges: CheckoutQuote["priceChanges"] = [];
  for (const [index, item] of items.entries()) {
    if (item.currency !== currency) {
      throw new CmsError(
        "Checkout requires all items to be priced in the same currency.",
        "CONFLICT",
      );
    }
    subtotal += item.lineSubtotal;
    if (!Number.isSafeInteger(subtotal)) {
      throw new CmsError("The cart subtotal is too large.", "CONFLICT");
    }
    const previous = cart.items[index];
    if (previous.unitAmount !== item.unitAmount || previous.currency !== item.currency) {
      priceChanges.push({
        variantId: item.variantId,
        previous: { unitAmount: previous.unitAmount, currency: previous.currency },
        current: { unitAmount: item.unitAmount, currency: item.currency },
      });
    }
  }

  const computed = resolveAdjustments
    ? await resolveAdjustments({
        request,
        items: items.map((item) => ({ ...item })),
        currency,
        subtotal,
      })
    : { shipping: 0, discount: 0, tax: 0 };
  const parsed = checkoutAdjustmentsSchema.safeParse(computed);
  if (!parsed.success) {
    throw new CmsError(
      "Review your checkout options and select an available shipping method.",
      "CONFLICT",
      {
        reason: "ADJUSTMENTS_UNAVAILABLE",
      },
    );
  }
  const adjustments = parsed.data;
  const payableAmount = Number(
    BigInt(subtotal) +
      BigInt(adjustments.shipping) -
      BigInt(adjustments.discount) +
      BigInt(adjustments.tax),
  );
  if (!Number.isSafeInteger(payableAmount) || payableAmount <= 0) {
    throw new CmsError("The payable checkout amount is invalid.", "CONFLICT");
  }
  const version = createHash("sha256")
    .update(
      JSON.stringify([
        name,
        owner,
        cart.revision,
        items,
        adjustments,
        payableAmount,
        selections.map(({ inventory }) => inventory === null),
        validationVersions,
      ]),
    )
    .digest("hex");
  return {
    quote: { version, currency, items, subtotal, priceChanges, adjustments, payableAmount },
    inventory: new Map(selections.map(({ item, inventory }) => [item.variantId, inventory])),
  };
}
