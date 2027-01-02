import { useState } from "react";
import { formatMoney } from "tancommerce/money";
import {
  buildSalesReportChartSeries,
  buildSelectedProductComparisonChartSegments,
  buildSelectedVariantComparisonChartSegments,
  getSalesReportChartBucketCount,
  getSalesReportChartIntervals,
  isSalesReportChartCurrencyMetric,
} from "./category-sales-report-chart.ts";
import type {
  SalesReportProduct,
  SalesReportProductChartSegment,
  SalesReportVariant,
  SalesReportChartInterval,
  SalesReportChartMetric,
  SalesReportChartData,
} from "./category-sales-report-chart.ts";

const chartMetrics: ReadonlyArray<{ id: SalesReportChartMetric; label: string }> = [
  { id: "itemsSold", label: "Items sold" },
  { id: "netSales", label: "Net sales" },
  { id: "orders", label: "Orders" },
];

const maxChartBuckets = 366;
const weekDays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const intervalLabels: Record<SalesReportChartInterval, string> = {
  hour: "Hour",
  day: "Day",
  week: "Week",
  month: "Month",
  quarter: "Quarter",
  year: "Year",
};

function formatValue(value: number, metric: SalesReportChartMetric, currency?: string) {
  if (isSalesReportChartCurrencyMetric(metric) && currency) {
    return formatMoney({ amount: value, currency });
  }
  return new Intl.NumberFormat().format(value);
}

export function SalesReportChart({
  current,
  comparison,
  title = "Category sales trends",
  description = "Whole-store totals.",
  dateDescription = "order placement dates",
  metricOptions = chartMetrics,
  intervalOptions,
  selectedMetric,
  onMetricChange,
  headingId = "sales-report-chart-heading",
  products = [],
  variants,
}: {
  current: SalesReportChartData;
  comparison?: SalesReportChartData;
  title?: string;
  description?: string;
  dateDescription?: string;
  metricOptions?: ReadonlyArray<{ id: SalesReportChartMetric; label: string }>;
  intervalOptions?: ReadonlyArray<SalesReportChartInterval>;
  selectedMetric?: SalesReportChartMetric;
  onMetricChange?: (metric: SalesReportChartMetric) => void;
  headingId?: string;
  products?: ReadonlyArray<SalesReportProduct>;
  variants?: ReadonlyArray<SalesReportVariant>;
}) {
  const [internalMetric, setInternalMetric] = useState<SalesReportChartMetric>(
    metricOptions[0]?.id ?? "orders",
  );
  const requestedMetric = selectedMetric ?? internalMetric;
  const metric = metricOptions.some((option) => option.id === requestedMetric)
    ? requestedMetric
    : (metricOptions[0]?.id ?? "orders");
  const [interval, setInterval] = useState<SalesReportChartInterval>("day");
  const [chartType, setChartType] = useState<"line" | "bar">("line");
  const [showCurrent, setShowCurrent] = useState(true);
  const [showComparison, setShowComparison] = useState(true);
  const [currency, setCurrency] = useState("");
  const currentDailyTotals = current.dailyTotalsByCurrency ?? [];
  const comparisonDailyTotals = comparison?.dailyTotalsByCurrency ?? [];
  const intervals =
    intervalOptions ?? getSalesReportChartIntervals(current.startDate, current.endDate);
  const selectedInterval = intervals.includes(interval) ? interval : "day";
  const currentHourlyTotals = current.hourlyTotalsBySlot ?? [];
  const comparisonHourlyTotals = comparison?.hourlyTotalsBySlot ?? [];
  const currentWeekStartsOn = current.weekStartsOn ?? 1;
  const currentCurrencies = [
    ...new Set(
      selectedInterval === "hour"
        ? currentHourlyTotals.flatMap((slot) => slot.totalsByCurrency.map((row) => row.currency))
        : currentDailyTotals.map((row) => row.currency),
    ),
  ].sort();
  const currencies = [
    ...new Set([
      ...currentCurrencies,
      ...(selectedInterval === "hour"
        ? comparisonHourlyTotals.flatMap((slot) => slot.totalsByCurrency.map((row) => row.currency))
        : comparisonDailyTotals.map((row) => row.currency)),
    ]),
  ].sort();
  const selectedCurrency =
    currency && currencies.includes(currency) ? currency : (currentCurrencies[0] ?? currencies[0]);
  const tooManyBuckets =
    getSalesReportChartBucketCount(
      current.startDate,
      current.endDate,
      selectedInterval,
      currentWeekStartsOn,
    ) > maxChartBuckets;
  let chartData:
    | ReturnType<typeof buildSalesReportChartSeries>
    | SalesReportProductChartSegment
    | null = null;
  let productSegments: Array<SalesReportProductChartSegment> = [];
  if (!tooManyBuckets) {
    try {
      const productMetric = metric === "itemsSold" || metric === "netSales" || metric === "orders";
      if (variants && variants.length > 0 && productMetric) {
        productSegments = buildSelectedVariantComparisonChartSegments({
          current,
          ...(comparison ? { comparison } : null),
          variants,
          metric,
          interval: selectedInterval,
          ...(isSalesReportChartCurrencyMetric(metric) && selectedCurrency
            ? { currency: selectedCurrency }
            : null),
        });
        chartData = productSegments[0] ?? null;
      } else if (products.length > 1 && productMetric) {
        productSegments = buildSelectedProductComparisonChartSegments({
          current,
          ...(comparison ? { comparison } : null),
          products,
          metric,
          interval: selectedInterval,
          ...(isSalesReportChartCurrencyMetric(metric) && selectedCurrency
            ? { currency: selectedCurrency }
            : null),
        });
        chartData = productSegments[0] ?? null;
      } else {
        chartData = buildSalesReportChartSeries({
          current: { ...current, dailyTotalsByCurrency: currentDailyTotals },
          ...(comparison
            ? { comparison: { ...comparison, dailyTotalsByCurrency: comparisonDailyTotals } }
            : null),
          metric,
          interval: selectedInterval,
          ...(isSalesReportChartCurrencyMetric(metric) && selectedCurrency
            ? { currency: selectedCurrency }
            : null),
        });
      }
    } catch {
      chartData = null;
      productSegments = [];
    }
  }
  const visibleSeries = (
    productSegments.length > 0
      ? productSegments.flatMap((segment) => segment.series)
      : (chartData?.series ?? [])
  ).filter((series) => (series.period === "current" ? showCurrent : showComparison));
  const minimum = Math.min(0, ...visibleSeries.flatMap((series) => series.values));
  const maximum = Math.max(1, ...visibleSeries.flatMap((series) => series.values));
  const width = 800;
  const height = 240;
  const left = 36;
  const right = 14;
  const top = 12;
  const bottom = 42;
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;
  const pointX = (index: number) =>
    chartData && chartData.dates.length > 1
      ? left + (index / (chartData.dates.length - 1)) * plotWidth
      : left + plotWidth / 2;
  const pointY = (value: number) => top + ((maximum - value) / (maximum - minimum)) * plotHeight;
  const zeroY = pointY(0);
  const xLabelStride = Math.max(1, Math.ceil((chartData?.dates.length ?? 0) / 8));
  const metricLabel = metricOptions.find((option) => option.id === metric)?.label ?? "Items sold";

  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId}>{title}</h2>
      <p>
        {description} Totals use {dateDescription} in {current.timeZone}. Counts combine currencies.
        Net sales stay separate by currency. Weekly buckets start on {weekDays[currentWeekStartsOn]}
        . The displayed chart uses the current period
        {comparison
          ? selectedInterval === "hour"
            ? " and comparison period aligned by local-hour occurrence."
            : " and comparison period by interval position."
          : "."}
        {selectedInterval === "hour"
          ? " Hour buckets use store-local time and include the UTC offset to distinguish repeated daylight-saving hours."
          : ""}
      </p>
      <label className="cms-commerce-chart-interval">
        Chart interval
        <select
          value={selectedInterval}
          onChange={(event) => {
            const nextInterval = intervals.find((value) => value === event.target.value);
            if (nextInterval) {
              setInterval(nextInterval);
            }
          }}
        >
          {intervals.map((value) => (
            <option key={value} value={value}>
              {intervalLabels[value]}
            </option>
          ))}
        </select>
      </label>
      <fieldset className="cms-commerce-chart-options">
        <legend>Chart metric</legend>
        {metricOptions.map((option) => (
          <label className="cms-commerce-check" key={option.id}>
            <input
              type="radio"
              name="sales-report-chart-metric"
              value={option.id}
              checked={metric === option.id}
              onChange={() => {
                if (onMetricChange) {
                  onMetricChange(option.id);
                } else {
                  setInternalMetric(option.id);
                }
              }}
            />
            {option.label}
          </label>
        ))}
      </fieldset>
      {isSalesReportChartCurrencyMetric(metric) && currencies.length > 0 ? (
        <label className="cms-commerce-chart-currency">
          Net sales currency
          <select value={selectedCurrency} onChange={(event) => setCurrency(event.target.value)}>
            {currencies.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <fieldset className="cms-commerce-chart-options">
        <legend>Chart type</legend>
        <label className="cms-commerce-check">
          <input
            type="radio"
            name="sales-report-chart-type"
            value="line"
            checked={chartType === "line"}
            onChange={() => setChartType("line")}
          />
          Line
        </label>
        <label className="cms-commerce-check">
          <input
            type="radio"
            name="sales-report-chart-type"
            value="bar"
            checked={chartType === "bar"}
            onChange={() => setChartType("bar")}
          />
          Bar
        </label>
      </fieldset>
      {comparison ? (
        <fieldset className="cms-commerce-chart-options">
          <legend>Visible periods</legend>
          <label className="cms-commerce-check">
            <input
              type="checkbox"
              checked={showCurrent}
              onChange={(event) => setShowCurrent(event.target.checked)}
            />
            Current period
          </label>
          <label className="cms-commerce-check">
            <input
              type="checkbox"
              checked={showComparison}
              onChange={(event) => setShowComparison(event.target.checked)}
            />
            Comparison period
          </label>
        </fieldset>
      ) : null}
      {tooManyBuckets ? (
        <p role="status">
          Charting supports up to {maxChartBuckets} {selectedInterval} buckets. Shorten the date
          range or choose a wider interval to view this chart.
        </p>
      ) : chartData === null ? (
        <p role="alert">Sales report chart data is unavailable or exceeds supported totals.</p>
      ) : chartData.dates.length === 0 || chartData.series.length === 0 ? (
        <p role="status">No chart data is available for this date range.</p>
      ) : (
        <>
          {productSegments.length > 0 ? (
            <div className="cms-commerce-product-chart-segments">
              {productSegments.map((segment) => {
                const segmentSeries = segment.series.filter((series) =>
                  series.period === "current" ? showCurrent : showComparison,
                );
                const segmentMaximum = Math.max(1, ...segmentSeries.flatMap((s) => s.values));
                const segmentPointX = (index: number) =>
                  segment.dates.length > 1
                    ? left + (index / (segment.dates.length - 1)) * plotWidth
                    : left + plotWidth / 2;
                const segmentPointY = (value: number) =>
                  top + plotHeight - (value / segmentMaximum) * plotHeight;
                const segmentLabelStride = Math.max(1, Math.ceil(segment.dates.length / 8));
                return (
                  <figure className="cms-commerce-chart" key={segment.productId}>
                    <figcaption>
                      {segment.productTitle}: {metricLabel}
                      {isSalesReportChartCurrencyMetric(metric) && selectedCurrency
                        ? ` (${selectedCurrency})`
                        : ""}{" "}
                      by {selectedInterval}
                    </figcaption>
                    <svg
                      aria-label={`${metricLabel} for ${segment.productTitle} by ${selectedInterval} from ${current.startDate} through ${current.endDate}`}
                      className="cms-commerce-chart-svg cms-commerce-product-chart-svg"
                      role="img"
                      viewBox={`0 0 ${width} ${height}`}
                    >
                      <line
                        className="cms-commerce-chart-axis"
                        x1={left}
                        x2={width - right}
                        y1={segmentPointY(0)}
                        y2={segmentPointY(0)}
                      />
                      {chartType === "line"
                        ? segmentSeries.map((series) => {
                            const points = series.values
                              .map(
                                (value, index) => `${segmentPointX(index)},${segmentPointY(value)}`,
                              )
                              .join(" ");
                            return (
                              <polyline
                                className={`cms-commerce-chart-line cms-commerce-chart-line--${series.period}`}
                                key={series.id}
                                points={points}
                              />
                            );
                          })
                        : segmentSeries.flatMap((series, seriesIndex) =>
                            series.values.map((value, index) => {
                              const bandWidth = plotWidth / series.values.length;
                              const barWidth = Math.max(
                                1,
                                Math.min(12, bandWidth / segmentSeries.length - 2),
                              );
                              const x =
                                left +
                                index * bandWidth +
                                seriesIndex * (bandWidth / segmentSeries.length);
                              const y = segmentPointY(value);
                              const baseline = segmentPointY(0);
                              return (
                                <rect
                                  className={`cms-commerce-chart-bar cms-commerce-chart-bar--${series.period}`}
                                  height={Math.abs(baseline - y)}
                                  key={`${series.id}:${index}`}
                                  width={barWidth}
                                  x={x}
                                  y={Math.min(baseline, y)}
                                />
                              );
                            }),
                          )}
                      {segment.labels.map((label, index) =>
                        index % segmentLabelStride === 0 || index === segment.dates.length - 1 ? (
                          <text
                            className="cms-commerce-chart-date"
                            key={segment.dates[index]}
                            x={segmentPointX(index)}
                            y={height - 12}
                          >
                            {label}
                          </text>
                        ) : null,
                      )}
                    </svg>
                  </figure>
                );
              })}
            </div>
          ) : (
            <figure className="cms-commerce-chart">
              <figcaption>
                {metricLabel}
                {isSalesReportChartCurrencyMetric(metric) && selectedCurrency
                  ? ` (${selectedCurrency})`
                  : ""}{" "}
                by {selectedInterval}
              </figcaption>
              <svg
                aria-label={`${metricLabel} by ${selectedInterval} from ${current.startDate} through ${current.endDate}`}
                className="cms-commerce-chart-svg"
                role="img"
                viewBox={`0 0 ${width} ${height}`}
              >
                <line
                  className="cms-commerce-chart-axis"
                  x1={left}
                  x2={width - right}
                  y1={zeroY}
                  y2={zeroY}
                />
                {chartType === "line"
                  ? visibleSeries.map((series) => {
                      const points = series.values
                        .map((value, index) => `${pointX(index)},${pointY(value)}`)
                        .join(" ");
                      return (
                        <polyline
                          className={`cms-commerce-chart-line cms-commerce-chart-line--${series.period}`}
                          key={series.id}
                          points={points}
                        />
                      );
                    })
                  : visibleSeries.flatMap((series, seriesIndex) =>
                      series.values.map((value, index) => {
                        const bandWidth = plotWidth / series.values.length;
                        const barWidth = Math.max(
                          1,
                          Math.min(12, bandWidth / visibleSeries.length - 2),
                        );
                        const x =
                          left +
                          index * bandWidth +
                          seriesIndex * (bandWidth / visibleSeries.length);
                        const y = pointY(value);
                        return (
                          <rect
                            className={`cms-commerce-chart-bar cms-commerce-chart-bar--${series.period}`}
                            height={Math.abs(zeroY - y)}
                            key={`${series.id}:${index}`}
                            width={barWidth}
                            x={x}
                            y={Math.min(zeroY, y)}
                          />
                        );
                      }),
                    )}
                {chartData.labels.map((label, index) =>
                  index % xLabelStride === 0 || index === chartData.dates.length - 1 ? (
                    <text
                      className="cms-commerce-chart-date"
                      key={chartData.dates[index]}
                      x={pointX(index)}
                      y={height - 12}
                    >
                      {label}
                    </text>
                  ) : null,
                )}
              </svg>
            </figure>
          )}
          <ul aria-label="Chart series" className="cms-commerce-chart-legend">
            {visibleSeries.map((series) => (
              <li className={`cms-commerce-chart-legend--${series.period}`} key={series.id}>
                {series.label}
              </li>
            ))}
            {visibleSeries.length === 0 ? <li>No periods are selected.</li> : null}
          </ul>
          <details>
            <summary>View chart data</summary>
            <div className="cms-commerce-chart-data">
              <table>
                <caption>
                  {intervalLabels[selectedInterval]} {metricLabel.toLocaleLowerCase()} values
                  grouped by {dateDescription}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">{intervalLabels[selectedInterval]}</th>
                    {visibleSeries.map((series) => (
                      <th key={series.id} scope="col">
                        {series.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {chartData.dates.map((date, index) => (
                    <tr key={date}>
                      <th scope="row">{chartData.labels[index]}</th>
                      {visibleSeries.map((series) => (
                        <td key={series.id}>
                          {formatValue(series.values[index] ?? 0, metric, series.currency)}
                        </td>
                      ))}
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
