export const catalogFilterCurrencies = ["USD", "EUR", "GBP", "NGN", "GHS", "KES", "ZAR"] as const;
export type CatalogFilterCurrency = (typeof catalogFilterCurrencies)[number];
export const catalogAvailabilityStatuses = ["in-stock", "out-of-stock", "on-backorder"] as const;
export type CatalogAvailabilityStatus = (typeof catalogAvailabilityStatuses)[number];
export type CatalogFilterAvailability = "purchasable" | "unavailable" | CatalogAvailabilityStatus;
export type CatalogFilterRating = "1" | "2" | "3" | "4" | "5";

export type CatalogFilterSearch = {
  currency?: CatalogFilterCurrency | "";
  minPrice?: string;
  maxPrice?: string;
  availability?: CatalogFilterAvailability | ReadonlyArray<CatalogAvailabilityStatus> | "";
  rating?: CatalogFilterRating | "";
};

export function catalogFilterQuery(filters: CatalogFilterSearch = {}) {
  const availability = filters.availability;
  const availabilityQuery =
    availability === undefined || availability === ""
      ? []
      : typeof availability === "string"
        ? [`availability=${encodeURIComponent(availability)}`]
        : availability.map((value) => `availability=${encodeURIComponent(value)}`);
  return [
    filters.currency && `currency=${encodeURIComponent(filters.currency)}`,
    filters.minPrice && `minPrice=${encodeURIComponent(filters.minPrice)}`,
    filters.maxPrice && `maxPrice=${encodeURIComponent(filters.maxPrice)}`,
    ...availabilityQuery,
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
