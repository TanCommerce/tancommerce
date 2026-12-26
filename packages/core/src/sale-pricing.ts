import { z } from "zod";

const dateFormatterCache = new Map<string, Intl.DateTimeFormat>();

export const saleDateSchema = z.iso.date();
export const storeTimeZoneSchema = z.string().trim().min(1).refine(isSupportedStoreTimeZone);

export function isSupportedStoreTimeZone(value: string) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function dateFormatter(timeZone: string) {
  let formatter = dateFormatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US-u-ca-gregory-nu-latn", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    dateFormatterCache.set(timeZone, formatter);
  }
  return formatter;
}

function localDateAt(epochMs: number, timeZone: string) {
  const parts = dateFormatter(timeZone).formatToParts(epochMs);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;
  return year && month && day ? `${year.padStart(4, "0")}-${month}-${day}` : "";
}

/** Find the first instant whose store-local calendar date is on or after the requested date. */
function firstInstantOnOrAfterLocalDate(date: string, timeZone: string): number | null {
  if (!saleDateSchema.safeParse(date).success || !isSupportedStoreTimeZone(timeZone)) {
    return null;
  }
  const utcMidnight = Date.parse(`${date}T00:00:00.000Z`);
  let low = utcMidnight - 36 * 60 * 60 * 1000;
  let high = utcMidnight + 36 * 60 * 60 * 1000;
  if (localDateAt(low, timeZone) >= date || localDateAt(high, timeZone) < date) {
    return null;
  }
  while (high - low > 1) {
    const middle = low + Math.floor((high - low) / 2);
    if (localDateAt(middle, timeZone) < date) {
      low = middle;
    } else {
      high = middle;
    }
  }
  return high;
}

function nextDate(date: string) {
  const nextDay = Date.parse(`${date}T00:00:00.000Z`) + 24 * 60 * 60 * 1000;
  return Number.isFinite(nextDay) ? new Date(nextDay).toISOString().slice(0, 10) : null;
}

/** Convert inclusive store-local calendar dates to an exclusive UTC interval. */
export function storeCalendarDateRange({
  startDate,
  endDate,
  timeZone,
}: {
  startDate: string;
  endDate: string;
  timeZone: string;
}) {
  if (
    !saleDateSchema.safeParse(startDate).success ||
    !saleDateSchema.safeParse(endDate).success ||
    startDate > endDate ||
    !isSupportedStoreTimeZone(timeZone)
  ) {
    return null;
  }
  const endDateExclusive = nextDate(endDate);
  if (!endDateExclusive) {
    return null;
  }
  const startInclusive = firstInstantOnOrAfterLocalDate(startDate, timeZone);
  const endExclusive = firstInstantOnOrAfterLocalDate(endDateExclusive, timeZone);
  if (startInclusive === null || endExclusive === null || startInclusive >= endExclusive) {
    return null;
  }
  return {
    startInclusive: new Date(startInclusive).toISOString(),
    endExclusive: new Date(endExclusive).toISOString(),
  };
}

function saleDateAtom(instant: number) {
  return new Date(instant).toISOString().replace(".000Z", "+00:00");
}

/** Convert store-local sale dates to second-precision UTC timestamps for public metadata. */
export function saleMetadataDates({
  startsOn,
  endsOn,
  timeZone,
}: {
  startsOn?: unknown;
  endsOn?: unknown;
  timeZone: string;
}): { start?: string; end?: string } {
  const dates: { start?: string; end?: string } = {};
  if (typeof startsOn === "string") {
    const start = firstInstantOnOrAfterLocalDate(startsOn, timeZone);
    if (start !== null) {
      dates.start = saleDateAtom(start);
    }
  }
  if (typeof endsOn === "string" && saleDateSchema.safeParse(endsOn).success) {
    const following = nextDate(endsOn);
    const end = following ? firstInstantOnOrAfterLocalDate(following, timeZone) : null;
    if (end !== null) {
      dates.end = saleDateAtom(end - 1000);
    }
  }
  return dates;
}

function saleWindowContainsNow({
  startsOn,
  endsOn,
  now,
  timeZone,
}: {
  startsOn?: unknown;
  endsOn?: unknown;
  now: number;
  timeZone: string;
}) {
  if (startsOn !== undefined && startsOn !== null && startsOn !== "") {
    if (typeof startsOn !== "string") {
      return false;
    }
    const start = firstInstantOnOrAfterLocalDate(startsOn, timeZone);
    if (start === null || now < start) {
      return false;
    }
  }
  if (endsOn !== undefined && endsOn !== null && endsOn !== "") {
    if (typeof endsOn !== "string") {
      return false;
    }
    const dayAfterEnd = nextDate(endsOn);
    if (!dayAfterEnd) {
      return false;
    }
    const endExclusive = firstInstantOnOrAfterLocalDate(dayAfterEnd, timeZone);
    if (endExclusive === null || now >= endExclusive) {
      return false;
    }
  }
  return true;
}

export function activeSalePrice({
  regularPrice,
  enabled,
  salePrice,
  startsOn,
  endsOn,
  now = Date.now(),
  timeZone = "UTC",
}: {
  regularPrice: number;
  enabled: boolean;
  salePrice: unknown;
  startsOn?: unknown;
  endsOn?: unknown;
  now?: number;
  timeZone?: string;
}) {
  const amount =
    typeof salePrice === "number"
      ? salePrice
      : typeof salePrice === "string" && /^(?:0|[1-9]\d*)$/.test(salePrice)
        ? Number(salePrice)
        : null;
  if (
    !enabled ||
    amount === null ||
    !Number.isSafeInteger(amount) ||
    amount < 0 ||
    amount >= regularPrice ||
    !saleWindowContainsNow({ startsOn, endsOn, now, timeZone })
  ) {
    return null;
  }
  return amount;
}
