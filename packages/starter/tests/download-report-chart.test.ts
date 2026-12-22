import { expect, it } from "vite-plus/test";
import {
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
    dates: ["2026-03-07", "2026-03-08", "2026-03-09"],
    values: [0, 4, 0],
    maximum: 4,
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
});
