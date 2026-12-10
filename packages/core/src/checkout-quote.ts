import { createHash } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { loadCatalogSelection, readOwnedCart } from "./cart-store.ts";
import type { CheckoutQuote } from "./types.ts";

export async function getCheckoutQuote(name: string, owner: string): Promise<CheckoutQuote> {
  const cart = await readOwnedCart(name, owner);
  const { quote } = await priceCheckoutCart(name, owner, cart);
  return quote;
}

export async function priceCheckoutCart(
  name: string,
  owner: string,
  cart: Awaited<ReturnType<typeof readOwnedCart>>,
): Promise<{ quote: CheckoutQuote; inventory: Map<string, number> }> {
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

  const version = createHash("sha256")
    .update(JSON.stringify([name, owner, cart.revision, items]))
    .digest("hex");
  return {
    quote: { version, currency, items, subtotal, priceChanges },
    inventory: new Map(selections.map(({ item, inventory }) => [item.variantId, inventory])),
  };
}
