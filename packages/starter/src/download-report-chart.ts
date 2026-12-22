export const DOWNLOAD_REPORT_CHART_MAX_DAYS = 366;

export type DownloadReportDailyTotal = {
  date: string;
  downloadAuthorizations: number;
};

export type DownloadReportChartSeries =
  | {
      status: "ready";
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

/** Fill quiet dates with zeroes for an accessible, bounded daily authorization chart. */
export function buildDownloadReportChartSeries(input: {
  startDate: string;
  endDate: string;
  byDate: ReadonlyArray<DownloadReportDailyTotal>;
}): DownloadReportChartSeries {
  const start = utcDay(input.startDate);
  const end = utcDay(input.endDate);
  const dayCount = Math.floor((end - start) / millisecondsPerDay) + 1;
  if (dayCount < 1) {
    throw new RangeError("The download report chart date range is invalid.");
  }
  if (dayCount > DOWNLOAD_REPORT_CHART_MAX_DAYS) {
    return {
      status: "limit_exceeded",
      dayCount,
      dayLimit: DOWNLOAD_REPORT_CHART_MAX_DAYS,
    };
  }

  const counts = new Map<string, number>();
  for (const row of input.byDate) {
    utcDay(row.date);
    if (!Number.isSafeInteger(row.downloadAuthorizations) || row.downloadAuthorizations < 0) {
      throw new RangeError("The download report chart total is invalid.");
    }
    if (row.date < input.startDate || row.date > input.endDate) {
      continue;
    }
    const total = (counts.get(row.date) ?? 0) + row.downloadAuthorizations;
    if (!Number.isSafeInteger(total)) {
      throw new RangeError("The download report chart total exceeds supported bounds.");
    }
    counts.set(row.date, total);
  }

  const dates = Array.from({ length: dayCount }, (_, offset) =>
    new Date(start + offset * millisecondsPerDay).toISOString().slice(0, 10),
  );
  const values = dates.map((date) => counts.get(date) ?? 0);
  return {
    status: "ready",
    dates,
    values,
    maximum: Math.max(1, ...values),
  };
}
