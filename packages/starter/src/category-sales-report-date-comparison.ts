export type CategorySalesPeriodComparison = "previous_period" | "previous_year";

export type CategorySalesDateRange = {
  startDate: string;
  endDate: string;
};

const millisecondsPerDay = 24 * 60 * 60 * 1000;

function parseCalendarDate(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
    ? date
    : null;
}

function formatCalendarDate(date: Date): string | null {
  const year = date.getUTCFullYear();
  if (year < 1 || year > 9999) {
    return null;
  }
  return `${String(year).padStart(4, "0")}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

function subtractCalendarYear(date: Date): Date | null {
  const year = date.getUTCFullYear() - 1;
  if (year < 1) {
    return null;
  }
  const month = date.getUTCMonth();
  const lastDayOfMonth = new Date(0);
  lastDayOfMonth.setUTCHours(0, 0, 0, 0);
  lastDayOfMonth.setUTCFullYear(year, month + 1, 0);
  const result = new Date(date.getTime());
  result.setUTCFullYear(year, month, Math.min(date.getUTCDate(), lastDayOfMonth.getUTCDate()));
  return result;
}

export function getCategorySalesComparisonDateRange(
  range: CategorySalesDateRange,
  comparison: CategorySalesPeriodComparison,
): CategorySalesDateRange | null {
  const startDate = parseCalendarDate(range.startDate);
  const endDate = parseCalendarDate(range.endDate);
  if (!startDate || !endDate || startDate.getTime() > endDate.getTime()) {
    return null;
  }

  if (comparison === "previous_year") {
    const previousStart = subtractCalendarYear(startDate);
    const previousEnd = subtractCalendarYear(endDate);
    if (!previousStart || !previousEnd) {
      return null;
    }
    const previousStartDate = formatCalendarDate(previousStart);
    const previousEndDate = formatCalendarDate(previousEnd);
    return previousStartDate && previousEndDate
      ? { startDate: previousStartDate, endDate: previousEndDate }
      : null;
  }

  const elapsedDays = (endDate.getTime() - startDate.getTime()) / millisecondsPerDay;
  const previousEnd = new Date(startDate.getTime() - millisecondsPerDay);
  const previousStart = new Date(previousEnd.getTime() - elapsedDays * millisecondsPerDay);
  const previousStartDate = formatCalendarDate(previousStart);
  const previousEndDate = formatCalendarDate(previousEnd);
  return previousStartDate && previousEndDate
    ? { startDate: previousStartDate, endDate: previousEndDate }
    : null;
}
