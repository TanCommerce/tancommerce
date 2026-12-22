export const DOWNLOAD_REPORT_CHART_MAX_DAYS = 366;

export type DownloadReportChartInterval = "hour" | "day" | "week" | "month" | "quarter" | "year";

export type DownloadReportDailyTotal = {
  date: string;
  downloadAuthorizations: number;
};

export type DownloadReportHourlyTotal = {
  hour: number;
  downloadAuthorizations: number;
};

export type DownloadReportChartSeries =
  | {
      status: "ready";
      interval: DownloadReportChartInterval;
      dates: Array<string>;
      values: Array<number>;
      maximum: number;
    }
  | {
      status: "limit_exceeded";
      dayCount: number;
      dayLimit: number;
    };

const millisecondsPerDay = 24 * 60 * 60 * 1000;

function utcDay(value: string) {
  const time = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value) {
    throw new RangeError("The download report chart date is invalid.");
  }
  return time;
}

function dayCountForRange(startDate: string, endDate: string) {
  const start = utcDay(startDate);
  const end = utcDay(endDate);
  const dayCount = Math.floor((end - start) / millisecondsPerDay) + 1;
  if (dayCount < 1) {
    throw new RangeError("The download report chart date range is invalid.");
  }
  return { start, end, dayCount };
}

/** Available buckets follow the WooCommerce Analytics date-range bands up to this chart's cap. */
export function availableDownloadReportChartIntervals(input: {
  startDate: string;
  endDate: string;
}): Array<DownloadReportChartInterval> {
  const { dayCount } = dayCountForRange(input.startDate, input.endDate);
  if (dayCount > DOWNLOAD_REPORT_CHART_MAX_DAYS) {
    return [];
  }
  if (dayCount === 1) {
    return ["day", "hour"];
  }
  if (dayCount >= 90) {
    return dayCount >= 365
      ? ["day", "week", "month", "quarter", "year"]
      : ["day", "week", "month", "quarter"];
  }
  if (dayCount >= 29) {
    return ["day", "week", "month"];
  }
  if (dayCount >= 7) {
    return ["day", "week"];
  }
  return ["day"];
}

function bucketStartDate(value: string, interval: DownloadReportChartInterval) {
  const time = utcDay(value);
  const date = new Date(time);
  if (interval === "week") {
    const daysSinceMonday = (date.getUTCDay() + 6) % 7;
    return new Date(time - daysSinceMonday * millisecondsPerDay).toISOString().slice(0, 10);
  }
  if (interval === "month") {
    return `${value.slice(0, 7)}-01`;
  }
  if (interval === "quarter") {
    const quarterStartMonth = Math.floor(date.getUTCMonth() / 3) * 3 + 1;
    return `${date.getUTCFullYear()}-${String(quarterStartMonth).padStart(2, "0")}-01`;
  }
  if (interval === "year") {
    return `${date.getUTCFullYear()}-01-01`;
  }
  return value;
}

/** Fill quiet periods with zeroes for an accessible, bounded authorization chart. */
export function buildDownloadReportChartSeries(input: {
  startDate: string;
  endDate: string;
  byDate: ReadonlyArray<DownloadReportDailyTotal>;
  byHour?: ReadonlyArray<DownloadReportHourlyTotal>;
  interval?: DownloadReportChartInterval;
}): DownloadReportChartSeries {
  const { start, dayCount } = dayCountForRange(input.startDate, input.endDate);
  if (dayCount > DOWNLOAD_REPORT_CHART_MAX_DAYS) {
    return {
      status: "limit_exceeded",
      dayCount,
      dayLimit: DOWNLOAD_REPORT_CHART_MAX_DAYS,
    };
  }
  const interval = input.interval ?? "day";
  if (!availableDownloadReportChartIntervals(input).includes(interval)) {
    throw new RangeError("The download report chart interval is unavailable for this date range.");
  }

  if (interval === "hour") {
    if (input.byHour === undefined) {
      throw new RangeError("The download report hourly chart data is unavailable.");
    }
    const hourlyCounts = new Map<number, number>();
    for (const row of input.byHour) {
      if (
        !Number.isSafeInteger(row.hour) ||
        row.hour < 0 ||
        row.hour > 23 ||
        !Number.isSafeInteger(row.downloadAuthorizations) ||
        row.downloadAuthorizations < 0
      ) {
        throw new RangeError("The download report chart total is invalid.");
      }
      const total = (hourlyCounts.get(row.hour) ?? 0) + row.downloadAuthorizations;
      if (!Number.isSafeInteger(total)) {
        throw new RangeError("The download report chart total exceeds supported bounds.");
      }
      hourlyCounts.set(row.hour, total);
    }
    const dates = Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, "0")}:00`);
    const values = dates.map((date) => hourlyCounts.get(Number(date.slice(0, 2))) ?? 0);
    return {
      status: "ready",
      interval,
      dates,
      values,
      maximum: Math.max(1, ...values),
    };
  }

  const dailyCounts = new Map<string, number>();
  for (const row of input.byDate) {
    utcDay(row.date);
    if (!Number.isSafeInteger(row.downloadAuthorizations) || row.downloadAuthorizations < 0) {
      throw new RangeError("The download report chart total is invalid.");
    }
    if (row.date < input.startDate || row.date > input.endDate) {
      continue;
    }
    const total = (dailyCounts.get(row.date) ?? 0) + row.downloadAuthorizations;
    if (!Number.isSafeInteger(total)) {
      throw new RangeError("The download report chart total exceeds supported bounds.");
    }
    dailyCounts.set(row.date, total);
  }

  const counts = new Map<string, number>();
  for (let offset = 0; offset < dayCount; offset += 1) {
    const date = new Date(start + offset * millisecondsPerDay).toISOString().slice(0, 10);
    const bucket = bucketStartDate(date, interval);
    const total = (counts.get(bucket) ?? 0) + (dailyCounts.get(date) ?? 0);
    if (!Number.isSafeInteger(total)) {
      throw new RangeError("The download report chart total exceeds supported bounds.");
    }
    counts.set(bucket, total);
  }
  const dates = [...counts.keys()].sort();
  const values = dates.map((date) => counts.get(date) ?? 0);
  return {
    status: "ready",
    interval,
    dates,
    values,
    maximum: Math.max(1, ...values),
  };
}
