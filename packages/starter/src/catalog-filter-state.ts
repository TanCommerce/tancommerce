import { currencyScale } from "./currency-scale.ts";

export const catalogFilterCurrencies = [
  "USD",
  "EUR",
  "GBP",
  "NGN",
  "GHS",
  "KES",
  "ZAR",
  "JPY",
] as const;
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

/** Expand legacy availability choices into the individual stock statuses. */
export function selectedCatalogAvailability(
  value: CatalogFilterSearch["availability"],
  status: CatalogAvailabilityStatus,
) {
  if (Array.isArray(value)) {
    return value.includes(status);
  }
  if (value === "purchasable") {
    return status === "in-stock" || status === "on-backorder";
  }
  if (value === "unavailable") {
    return status === "out-of-stock";
  }
  return value === status;
}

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
export function catalogPriceMinorUnits(value: string, currency: string) {
  const match = /^(0|[1-9]\d*)(?:\.(\d+))?$/.exec(value);
  if (!match || !currency) {
    return undefined;
  }
  const digits = currencyScale(currency);
  if ((match[2]?.length ?? 0) > digits) {
    return undefined;
  }
  const amount = Number(match[1] + (match[2] ?? "").padEnd(digits, "0"));
  return Number.isSafeInteger(amount) ? amount : undefined;
}
