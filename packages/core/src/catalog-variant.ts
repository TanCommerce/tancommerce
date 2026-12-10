import type { ReadResult } from "@tanstack/cms-core";
import { catalogCurrencies } from "./collections/index.ts";

/** Validate the variant fields used by both catalog views and cart writes. */
export function parseCatalogVariant({ id, doc }: ReadResult) {
  const { product, sku, priceCents, currency, inventory, isActive } = doc;
  const supportedCurrency = catalogCurrencies.find((code) => code === currency);
  if (
    typeof product !== "string" ||
    typeof sku !== "string" ||
    !supportedCurrency ||
    typeof priceCents !== "number" ||
    !Number.isSafeInteger(priceCents) ||
    priceCents < 0 ||
    typeof inventory !== "number" ||
    !Number.isSafeInteger(inventory) ||
    inventory < 0 ||
    isActive === false
  ) {
    return null;
  }

  return { id, product, sku, amount: priceCents, currency: supportedCurrency, inventory };
}
