import { useState } from "react";
import {
  availableDownloadReportChartIntervals,
  buildDownloadReportChartSeries,
  DOWNLOAD_REPORT_CHART_MAX_DAYS,
} from "./download-report-chart.ts";
import type {
  DownloadReportChartInterval,
  DownloadReportChartSeries,
} from "./download-report-chart.ts";
import type {
  DownloadReportDailyTotal,
  DownloadReportHourlyTotal,
} from "./download-report-chart.ts";

export function DownloadReportChart({
  startDate,
  endDate,
  timeZone,
  byDate,
  byHour,
  interval,
}: {
  startDate: string;
  endDate: string;
  timeZone: string;
  byDate: ReadonlyArray<DownloadReportDailyTotal>;
  byHour?: ReadonlyArray<DownloadReportHourlyTotal>;
  interval?: DownloadReportChartInterval;
}) {
  const [selectedInterval, setSelectedInterval] = useState<DownloadReportChartInterval>(
    interval ?? "day",
  );
  let availableIntervals: Array<DownloadReportChartInterval>;
  try {
    availableIntervals = availableDownloadReportChartIntervals({ startDate, endDate });
  } catch {
    return (
      <section aria-labelledby="download-report-chart-heading">
        <h2 id="download-report-chart-heading">Download authorizations</h2>
        <p role="alert">Download report chart data is unavailable.</p>
      </section>
    );
  }
  const activeInterval = availableIntervals.includes(selectedInterval) ? selectedInterval : "day";
  let chart: DownloadReportChartSeries;
  try {
    chart = buildDownloadReportChartSeries({
      startDate,
      endDate,
      byDate,
      byHour,
      interval: activeInterval,
    });
  } catch {
    return (
      <section aria-labelledby="download-report-chart-heading">
        <h2 id="download-report-chart-heading">Download authorizations</h2>
        <p role="alert">Download report chart data is unavailable.</p>
      </section>
    );
  }

  return (
    <section aria-labelledby="download-report-chart-heading">
      <h2 id="download-report-chart-heading">Download authorizations</h2>
      <p>
        Repeated file authorizations count separately. Dates use the store time zone {timeZone}.
      </p>
      {availableIntervals.length > 1 ? (
        <label>
          Chart interval
          <select
            aria-label="Chart interval"
            value={activeInterval}
            onChange={(event) => {
              const nextInterval = availableIntervals.find(
                (value) => value === event.currentTarget.value,
              );
              if (nextInterval) {
                setSelectedInterval(nextInterval);
              }
            }}
          >
            {availableIntervals.map((value) => (
              <option key={value} value={value}>
                {value[0]?.toUpperCase()}
                {value.slice(1)}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {chart.status === "limit_exceeded" ? (
        <p role="status">
          The chart supports up to {DOWNLOAD_REPORT_CHART_MAX_DAYS} daily dates. Narrow the date
          range to view this chart. The report table retains the selected range.
        </p>
      ) : (
        <>
          <figure className="cms-commerce-chart">
            <figcaption>Download authorizations by {activeInterval}</figcaption>
            <svg
              aria-label={`Download authorizations by ${activeInterval} from ${startDate} through ${endDate} in ${timeZone}`}
              className="cms-commerce-chart-svg"
              role="img"
              viewBox="0 0 800 220"
            >
              <line className="cms-commerce-chart-axis" x1="36" x2="786" y1="178" y2="178" />
              {chart.dates.map((date, index) => {
                const bandWidth = 750 / chart.dates.length;
                const barWidth = Math.max(2, Math.min(20, bandWidth * 0.7));
                const value = chart.values[index] ?? 0;
                const barHeight = value === 0 ? 0 : Math.max(1, (value / chart.maximum) * 166);
                const x = 36 + index * bandWidth + (bandWidth - barWidth) / 2;
                return (
                  <rect
                    className="cms-commerce-chart-bar--current"
                    height={barHeight}
                    key={date}
                    width={barWidth}
                    x={x}
                    y={178 - barHeight}
                  >
                    <title>
                      {date}: {value} authorization{value === 1 ? "" : "s"}
                    </title>
                  </rect>
                );
              })}
              {chart.dates.map((date, index) => {
                const stride = Math.max(1, Math.ceil(chart.dates.length / 8));
                if (index % stride !== 0 && index !== chart.dates.length - 1) {
                  return null;
                }
                const x =
                  chart.dates.length > 1 ? 36 + (index / (chart.dates.length - 1)) * 750 : 411;
                const label =
                  activeInterval === "hour"
                    ? date
                    : new Intl.DateTimeFormat(undefined, {
                        month: "short",
                        day: "numeric",
                        timeZone: "UTC",
                      }).format(new Date(`${date}T00:00:00.000Z`));
                return (
                  <text className="cms-commerce-chart-date" key={date} x={x} y="205">
                    {label}
                  </text>
                );
              })}
            </svg>
          </figure>
          <details>
            <summary>View chart data</summary>
            <div className="cms-commerce-chart-data">
              <table>
                <caption>Download authorizations by store-local {activeInterval}</caption>
                <thead>
                  <tr>
                    <th scope="col">
                      {activeInterval === "hour"
                        ? "Store-local hour"
                        : activeInterval === "day"
                          ? "Date"
                          : "Period starting"}
                    </th>
                    <th scope="col">Download authorizations</th>
                  </tr>
                </thead>
                <tbody>
                  {chart.dates.map((date, index) => (
                    <tr key={date}>
                      <th scope="row">{date}</th>
                      <td>{chart.values[index] ?? 0}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
    </section>
  );
}
