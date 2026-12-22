export type SalesReportPeriodComparison = "previous_period" | "previous_year";

export type SalesReportDateRange = {
  startDate: string;
  endDate: string;
};

export type SalesReportDatePreset =
  | "today"
  | "yesterday"
  | "week_to_date"
  | "last_week"
  | "month_to_date"
  | "last_month"
  | "quarter_to_date"
  | "last_quarter"
  | "year_to_date"
  | "last_year";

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

function subtractCalendarMonths(date: Date, months: number): Date | null {
  const monthIndex = date.getUTCFullYear() * 12 + date.getUTCMonth() - months;
  const year = Math.floor(monthIndex / 12);
  const month = ((monthIndex % 12) + 12) % 12;
  if (year < 1 || year > 9999) {
    return null;
  }
  const lastDayOfMonth = new Date(0);
  lastDayOfMonth.setUTCHours(0, 0, 0, 0);
  lastDayOfMonth.setUTCFullYear(year, month + 1, 0);
  const result = new Date(0);
  result.setUTCHours(0, 0, 0, 0);
  result.setUTCFullYear(year, month, Math.min(date.getUTCDate(), lastDayOfMonth.getUTCDate()));
  return result;
}

function subtractCalendarDays(date: Date, days: number): Date | null {
  const result = new Date(date.getTime() - days * millisecondsPerDay);
  return Number.isFinite(result.getTime()) && result.getUTCFullYear() >= 1 ? result : null;
}

export function getSalesReportComparisonDateRange(
  range: SalesReportDateRange,
  comparison: SalesReportPeriodComparison,
  preset?: SalesReportDatePreset,
): SalesReportDateRange | null {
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

  if (preset === "today") {
    const previous = subtractCalendarDays(startDate, 1);
    const previousDate = previous ? formatCalendarDate(previous) : null;
    return previousDate ? { startDate: previousDate, endDate: previousDate } : null;
  }
  if (preset === "week_to_date") {
    const previousStart = subtractCalendarDays(startDate, 7);
    const previousEnd = subtractCalendarDays(endDate, 7);
    const previousStartDate = previousStart ? formatCalendarDate(previousStart) : null;
    const previousEndDate = previousEnd ? formatCalendarDate(previousEnd) : null;
    return previousStartDate && previousEndDate
      ? { startDate: previousStartDate, endDate: previousEndDate }
      : null;
  }
  if (preset === "month_to_date" || preset === "quarter_to_date") {
    const months = preset === "month_to_date" ? 1 : 3;
    const previousStart = subtractCalendarMonths(startDate, months);
    const previousEnd = subtractCalendarMonths(endDate, months);
    const previousStartDate = previousStart ? formatCalendarDate(previousStart) : null;
    const previousEndDate = previousEnd ? formatCalendarDate(previousEnd) : null;
    return previousStartDate && previousEndDate
      ? { startDate: previousStartDate, endDate: previousEndDate }
      : null;
  }
  if (preset === "year_to_date" || preset === "last_year") {
    const previousStart = subtractCalendarYear(startDate);
    const previousEnd = subtractCalendarYear(endDate);
    const previousStartDate = previousStart ? formatCalendarDate(previousStart) : null;
    const previousEndDate = previousEnd ? formatCalendarDate(previousEnd) : null;
    return previousStartDate && previousEndDate
      ? { startDate: previousStartDate, endDate: previousEndDate }
      : null;
  }

  const elapsedDays = Math.round((endDate.getTime() - startDate.getTime()) / millisecondsPerDay);
  const previousEnd = subtractCalendarDays(startDate, 1);
  const previousStart = previousEnd ? subtractCalendarDays(previousEnd, elapsedDays) : null;
  const previousStartDate = previousStart ? formatCalendarDate(previousStart) : null;
  const previousEndDate = previousEnd ? formatCalendarDate(previousEnd) : null;
  return previousStartDate && previousEndDate
    ? { startDate: previousStartDate, endDate: previousEndDate }
    : null;
}

export type CategorySalesPeriodComparison = SalesReportPeriodComparison;
export type CategorySalesDateRange = SalesReportDateRange;
export const getCategorySalesComparisonDateRange = getSalesReportComparisonDateRange;
