import { expect, it } from "vite-plus/test";
import {
  availableDownloadReportChartIntervals,
  buildDownloadReportChartSeries,
  DOWNLOAD_REPORT_CHART_MAX_DAYS,
} from "../src/download-report-chart.ts";

it("fills quiet store-local dates with zero authorization totals", () => {
  const chart = buildDownloadReportChartSeries({
    startDate: "2026-03-07",
    endDate: "2026-03-09",
    byDate: [
      { date: "2026-03-08", downloadAuthorizations: 4 },
      { date: "2026-02-28", downloadAuthorizations: 10 },
    ],
  });

  expect(chart).toEqual({
    status: "ready",
    interval: "day",
    dates: ["2026-03-07", "2026-03-08", "2026-03-09"],
    values: [0, 4, 0],
    maximum: 4,
  });
});

it("offers chart intervals based on WooCommerce's documented date-range bands", () => {
  expect(
    availableDownloadReportChartIntervals({ startDate: "2026-03-01", endDate: "2026-03-06" }),
  ).toEqual(["day"]);
  expect(
    availableDownloadReportChartIntervals({ startDate: "2026-03-01", endDate: "2026-03-01" }),
  ).toEqual(["day", "hour"]);
  expect(
    availableDownloadReportChartIntervals({ startDate: "2026-03-01", endDate: "2026-03-14" }),
  ).toEqual(["day", "week"]);
  expect(
    availableDownloadReportChartIntervals({ startDate: "2026-03-01", endDate: "2026-04-14" }),
  ).toEqual(["day", "week", "month"]);
  expect(
    availableDownloadReportChartIntervals({ startDate: "2026-01-01", endDate: "2026-04-30" }),
  ).toEqual(["day", "week", "month", "quarter"]);
  expect(
    availableDownloadReportChartIntervals({ startDate: "2026-01-01", endDate: "2026-12-31" }),
  ).toEqual(["day", "week", "month", "quarter", "year"]);
});

it("groups one store-local day into 24 hourly buckets and fills quiet hours", () => {
  const chart = buildDownloadReportChartSeries({
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    interval: "hour",
    byDate: [{ date: "2026-03-08", downloadAuthorizations: 3 }],
    byHour: [
      { hour: 1, downloadAuthorizations: 2 },
      { hour: 3, downloadAuthorizations: 1 },
    ],
  });

  expect(chart).toMatchObject({ status: "ready", interval: "hour", maximum: 2 });
  if (chart.status !== "ready") {
    throw new Error("Expected the hourly download chart to be ready");
  }
  expect(chart.dates).toEqual(
    Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, "0")}:00`),
  );
  expect(chart.values).toEqual([0, 2, 0, 1, ...Array.from({ length: 20 }, () => 0)]);
});

it("groups daily totals into Monday-start weeks and fills empty weeks", () => {
  const chart = buildDownloadReportChartSeries({
    startDate: "2026-03-02",
    endDate: "2026-03-22",
    interval: "week",
    byDate: [
      { date: "2026-03-02", downloadAuthorizations: 2 },
      { date: "2026-03-20", downloadAuthorizations: 3 },
    ],
  });

  expect(chart).toEqual({
    status: "ready",
    interval: "week",
    dates: ["2026-03-02", "2026-03-09", "2026-03-16"],
    values: [2, 0, 3],
    maximum: 3,
  });
});

it("groups monthly and quarterly totals using calendar boundaries", () => {
  const byDate = [
    { date: "2026-01-29", downloadAuthorizations: 2 },
    { date: "2026-02-02", downloadAuthorizations: 5 },
    { date: "2026-04-02", downloadAuthorizations: 7 },
  ];
  expect(
    buildDownloadReportChartSeries({
      startDate: "2026-01-29",
      endDate: "2026-04-30",
      interval: "month",
      byDate,
    }),
  ).toMatchObject({
    status: "ready",
    interval: "month",
    dates: ["2026-01-01", "2026-02-01", "2026-03-01", "2026-04-01"],
    values: [2, 5, 0, 7],
  });
  expect(
    buildDownloadReportChartSeries({
      startDate: "2026-01-29",
      endDate: "2026-04-30",
      interval: "quarter",
      byDate,
    }),
  ).toMatchObject({
    status: "ready",
    interval: "quarter",
    dates: ["2026-01-01", "2026-04-01"],
    values: [7, 7],
  });
});

it("groups year-long totals using calendar-year boundaries", () => {
  const chart = buildDownloadReportChartSeries({
    startDate: "2026-01-01",
    endDate: "2026-12-31",
    interval: "year",
    byDate: [
      { date: "2026-01-03", downloadAuthorizations: 2 },
      { date: "2026-12-24", downloadAuthorizations: 5 },
    ],
  });

  expect(chart).toMatchObject({
    status: "ready",
    interval: "year",
    dates: ["2026-01-01"],
    values: [7],
  });
});

it("reports an explicit chart limit without building oversized daily series", () => {
  const startDate = "2025-01-01";
  const endDate = new Date(
    Date.parse(`${startDate}T00:00:00.000Z`) + DOWNLOAD_REPORT_CHART_MAX_DAYS * 24 * 60 * 60 * 1000,
  )
    .toISOString()
    .slice(0, 10);

  expect(buildDownloadReportChartSeries({ startDate, endDate, byDate: [] })).toEqual({
    status: "limit_exceeded",
    dayCount: DOWNLOAD_REPORT_CHART_MAX_DAYS + 1,
    dayLimit: DOWNLOAD_REPORT_CHART_MAX_DAYS,
  });
});

it("rejects malformed range or report dates and unsafe totals", () => {
  expect(() =>
    buildDownloadReportChartSeries({ startDate: "2026-02-30", endDate: "2026-03-01", byDate: [] }),
  ).toThrow("chart date is invalid");
  expect(() =>
    buildDownloadReportChartSeries({
      startDate: "2026-03-01",
      endDate: "2026-03-02",
      byDate: [{ date: "2026-03-01x", downloadAuthorizations: 1 }],
    }),
  ).toThrow("chart date is invalid");
  expect(() =>
    buildDownloadReportChartSeries({
      startDate: "2026-03-01",
      endDate: "2026-03-02",
      byDate: [{ date: "2026-03-01", downloadAuthorizations: Number.MAX_SAFE_INTEGER + 1 }],
    }),
  ).toThrow("chart total is invalid");
  expect(() =>
    buildDownloadReportChartSeries({
      startDate: "2026-03-01",
      endDate: "2026-03-02",
      interval: "week",
      byDate: [],
    }),
  ).toThrow("interval is unavailable");
  expect(() =>
    buildDownloadReportChartSeries({
      startDate: "2026-03-01",
      endDate: "2026-03-02",
      byDate: [],
      byHour: [],
      interval: "hour",
    }),
  ).toThrow("interval is unavailable");
  expect(() =>
    buildDownloadReportChartSeries({
      startDate: "2026-03-01",
      endDate: "2026-03-01",
      byDate: [],
      interval: "hour",
    }),
  ).toThrow("hourly chart data is unavailable");
  expect(() =>
    buildDownloadReportChartSeries({
      startDate: "2026-03-01",
      endDate: "2026-03-01",
      byDate: [],
      byHour: [{ hour: 24, downloadAuthorizations: 1 }],
      interval: "hour",
    }),
  ).toThrow("chart total is invalid");
});
