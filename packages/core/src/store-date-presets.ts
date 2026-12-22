import { z } from "zod";
import { defaultStoreWeekStartsOn, storeWeekStartsOnSchema } from "./store-calendar-schema.ts";
import { isSupportedStoreTimeZone, saleDateSchema } from "./sale-pricing.ts";

export const productSalesDatePresetSchema = z.enum([
  "today",
  "yesterday",
  "week_to_date",
  "last_week",
  "month_to_date",
  "last_month",
  "quarter_to_date",
  "last_quarter",
  "year_to_date",
  "last_year",
]);

export type ProductSalesDatePreset = z.infer<typeof productSalesDatePresetSchema>;

const millisecondsPerDay = 24 * 60 * 60 * 1000;

function localDateAt(epochMs: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US-u-ca-gregory-nu-latn", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(epochMs);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;
  return year && month && day ? `${year.padStart(4, "0")}-${month}-${day}` : null;
}

function addDays(date: string, days: number) {
  const next = Date.parse(`${date}T00:00:00.000Z`) + days * millisecondsPerDay;
  return Number.isFinite(next) ? new Date(next).toISOString().slice(0, 10) : null;
}

function firstOfMonth(year: number, month: number) {
  const date = new Date(Date.UTC(year, month - 1, 1));
  return date.toISOString().slice(0, 10);
}

function lastOfMonth(year: number, month: number) {
  const date = new Date(Date.UTC(year, month, 0));
  return date.toISOString().slice(0, 10);
}

/** Resolve a named report period to inclusive store-local calendar dates. */
export function resolveProductSalesDatePreset(input: {
  preset: ProductSalesDatePreset;
  timeZone: string;
  weekStartsOn?: number;
  now?: Date;
}) {
  const weekStartsOn = input.weekStartsOn ?? defaultStoreWeekStartsOn;
  if (
    !isSupportedStoreTimeZone(input.timeZone) ||
    !storeWeekStartsOnSchema.safeParse(weekStartsOn).success
  ) {
    return null;
  }

  let today: string | null;
  try {
    today = localDateAt((input.now ?? new Date()).getTime(), input.timeZone);
  } catch {
    return null;
  }
  if (!today || !saleDateSchema.safeParse(today).success) {
    return null;
  }
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));

  switch (input.preset) {
    case "today":
      return { startDate: today, endDate: today };
    case "yesterday": {
      const yesterday = addDays(today, -1);
      return yesterday ? { startDate: yesterday, endDate: yesterday } : null;
    }
    case "week_to_date":
    case "last_week": {
      const weekday = new Date(Date.parse(`${today}T00:00:00.000Z`)).getUTCDay();
      const daysSinceWeekStart = (weekday - weekStartsOn + 7) % 7;
      const currentWeekStart = addDays(today, -daysSinceWeekStart);
      if (!currentWeekStart) {
        return null;
      }
      if (input.preset === "week_to_date") {
        return { startDate: currentWeekStart, endDate: today };
      }
      const lastWeekStart = addDays(currentWeekStart, -7);
      const lastWeekEnd = addDays(currentWeekStart, -1);
      return lastWeekStart && lastWeekEnd
        ? { startDate: lastWeekStart, endDate: lastWeekEnd }
        : null;
    }
    case "month_to_date":
      return { startDate: firstOfMonth(year, month), endDate: today };
    case "last_month": {
      const previousMonth = month === 1 ? 12 : month - 1;
      const previousYear = month === 1 ? year - 1 : year;
      return {
        startDate: firstOfMonth(previousYear, previousMonth),
        endDate: lastOfMonth(previousYear, previousMonth),
      };
    }
    case "quarter_to_date": {
      const quarterStartMonth = Math.floor((month - 1) / 3) * 3 + 1;
      return { startDate: firstOfMonth(year, quarterStartMonth), endDate: today };
    }
    case "last_quarter": {
      const currentQuarterStartMonth = Math.floor((month - 1) / 3) * 3 + 1;
      const previousQuarterStart = new Date(Date.UTC(year, currentQuarterStartMonth - 4, 1));
      const previousQuarterYear = previousQuarterStart.getUTCFullYear();
      const previousQuarterMonth = previousQuarterStart.getUTCMonth() + 1;
      return {
        startDate: firstOfMonth(previousQuarterYear, previousQuarterMonth),
        endDate: lastOfMonth(previousQuarterYear, previousQuarterMonth + 2),
      };
    }
    case "year_to_date":
      return { startDate: firstOfMonth(year, 1), endDate: today };
    case "last_year":
      return { startDate: firstOfMonth(year - 1, 1), endDate: lastOfMonth(year - 1, 12) };
  }
}
