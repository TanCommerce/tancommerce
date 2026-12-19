import type { ReadResult } from "@tanstack/cms-core";
import { catalogCurrencies } from "./collections/index.ts";
import { activeSalePrice } from "./sale-pricing.ts";

type BackorderPolicy = "no" | "notify" | "allow";

/** Validate the variant fields used by both catalog views and cart writes. */
export function parseCatalogVariant(
  { id, doc }: ReadResult,
  options: { now?: number; timeZone?: string; outOfStockThreshold?: number } = {},
) {
  const {
    product,
    sku,
    priceCents,
    currency,
    inventory,
    isActive,
    trackInventory,
    stockStatus,
    backorders,
  } = doc;
  let backorderPolicy: BackorderPolicy;
  if (backorders === "notify" || backorders === "allow") {
    backorderPolicy = backorders;
  } else if (backorders === undefined || backorders === "no") {
    backorderPolicy = "no";
  } else {
    return null;
  }
  const supportedCurrency = catalogCurrencies.find((code) => code === currency);
  const outOfStockThreshold = options.outOfStockThreshold ?? 0;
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
    !Number.isSafeInteger(outOfStockThreshold) ||
    outOfStockThreshold < 0 ||
    (trackInventory !== undefined && typeof trackInventory !== "boolean") ||
    (trackInventory === false && backorderPolicy !== "no") ||
    (stockStatus !== undefined &&
      stockStatus !== "in_stock" &&
      stockStatus !== "out_of_stock" &&
      stockStatus !== "on_backorder") ||
    isActive === false
  ) {
    return null;
  }

  const salePrice = activeSalePrice({
    regularPrice: priceCents,
    enabled: doc.salePriceEnabled === true,
    salePrice: doc.salePriceCents,
    startsOn: doc.saleStartsOn,
    endsOn: doc.saleEndsOn,
    ...options,
  });
  return {
    id,
    product,
    sku,
    amount: salePrice ?? priceCents,
    regularAmount: priceCents,
    onSale: salePrice !== null,
    currency: supportedCurrency,
    inventory,
    trackInventory: trackInventory !== false,
    backorders: backorderPolicy,
    ...(trackInventory === false && stockStatus === "on_backorder"
      ? { onBackorder: true as const }
      : trackInventory !== false && backorderPolicy === "notify" && inventory === 0
        ? { onBackorder: true as const }
        : null),
    inStock:
      trackInventory === false
        ? stockStatus !== "out_of_stock"
        : inventory > outOfStockThreshold || backorderPolicy !== "no",
  };
}
