export const catalogFilterCurrencies = ["USD", "EUR", "GBP", "NGN", "GHS", "KES", "ZAR"] as const;
export type CatalogFilterCurrency = (typeof catalogFilterCurrencies)[number];
export type CatalogFilterAvailability = "purchasable" | "unavailable";
export type CatalogFilterRating = "1" | "2" | "3" | "4" | "5";

export type CatalogFilterSearch = {
  currency?: CatalogFilterCurrency | "";
  minPrice?: string;
  maxPrice?: string;
  availability?: CatalogFilterAvailability | "";
  rating?: CatalogFilterRating | "";
};

export function catalogFilterQuery(filters: CatalogFilterSearch = {}) {
  return [
    filters.currency && `currency=${encodeURIComponent(filters.currency)}`,
    filters.minPrice && `minPrice=${encodeURIComponent(filters.minPrice)}`,
    filters.maxPrice && `maxPrice=${encodeURIComponent(filters.maxPrice)}`,
    filters.availability && `availability=${encodeURIComponent(filters.availability)}`,
    filters.rating && `rating=${encodeURIComponent(filters.rating)}`,
  ].filter(Boolean);
}

/** Convert a decimal price to integer minor units without floating-point rounding. */
export function catalogPriceMinorUnits(value: string): number | undefined {
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(value)) {
    return undefined;
  }
  const [whole, fraction = ""] = value.split(".");
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(amount) ? amount : undefined;
}
