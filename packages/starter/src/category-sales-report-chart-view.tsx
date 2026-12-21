import { useState } from "react";
import { formatMoney } from "tancommerce/money";
import { buildCategorySalesChartSeries } from "./category-sales-report-chart.ts";
import type { CategorySalesChartMetric } from "./category-sales-report-chart.ts";
import type { CategorySalesReport } from "./category-sales-report-loader.ts";

const chartMetrics: ReadonlyArray<{ id: CategorySalesChartMetric; label: string }> = [
  { id: "itemsSold", label: "Items sold" },
  { id: "netSales", label: "Net sales" },
  { id: "orders", label: "Orders" },
];

const maxDailyChartDays = 366;

function formatValue(value: number, metric: CategorySalesChartMetric, currency?: string) {
  if (metric === "netSales" && currency) {
    return formatMoney({ amount: value, currency });
  }
  return new Intl.NumberFormat().format(value);
}

function dateCount(startDate: string, endDate: string) {
  const start = Date.parse(`${startDate}T00:00:00.000Z`);
  const end = Date.parse(`${endDate}T00:00:00.000Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
    return 0;
  }
  return Math.floor((end - start) / (24 * 60 * 60 * 1000)) + 1;
}

export function CategorySalesReportChart({
  current,
  comparison,
}: {
  current: CategorySalesReport;
  comparison?: CategorySalesReport;
}) {
  const [metric, setMetric] = useState<CategorySalesChartMetric>("itemsSold");
  const [chartType, setChartType] = useState<"line" | "bar">("line");
  const [showCurrent, setShowCurrent] = useState(true);
  const [showComparison, setShowComparison] = useState(true);
  const [currency, setCurrency] = useState("");
  const currentDailyTotals = current.dailyTotalsByCurrency ?? [];
  const comparisonDailyTotals = comparison?.dailyTotalsByCurrency ?? [];
  const currentCurrencies = [...new Set(currentDailyTotals.map((row) => row.currency))].sort();
  const currencies = [
    ...new Set([...currentCurrencies, ...comparisonDailyTotals.map((row) => row.currency)]),
  ].sort();
  const selectedCurrency =
    currency && currencies.includes(currency) ? currency : (currentCurrencies[0] ?? currencies[0]);
  const tooManyDays = dateCount(current.startDate, current.endDate) > maxDailyChartDays;
  let chartData: ReturnType<typeof buildCategorySalesChartSeries> | null = null;
  if (!tooManyDays) {
    try {
      chartData = buildCategorySalesChartSeries({
        current: { ...current, dailyTotalsByCurrency: currentDailyTotals },
        ...(comparison
          ? { comparison: { ...comparison, dailyTotalsByCurrency: comparisonDailyTotals } }
          : null),
        metric,
        ...(metric === "netSales" && selectedCurrency ? { currency: selectedCurrency } : null),
      });
    } catch {
      chartData = null;
    }
  }
  const visibleSeries = (chartData?.series ?? []).filter((series) =>
    series.period === "current" ? showCurrent : showComparison,
  );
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
  const pointY = (value: number) => top + plotHeight - (value / maximum) * plotHeight;
  const xLabelStride = Math.max(1, Math.ceil((chartData?.dates.length ?? 0) / 8));
  const metricLabel = chartMetrics.find((option) => option.id === metric)?.label ?? "Items sold";

  return (
    <section aria-labelledby="category-sales-chart-heading">
      <h2 id="category-sales-chart-heading">Category sales trends</h2>
      <p>
        Daily whole-store totals use order placement dates in {current.timeZone}. Counts combine
        currencies. Net sales stay separate by currency. The displayed chart uses the current and
        comparison periods by interval position.
      </p>
      <fieldset className="cms-commerce-chart-options">
        <legend>Chart metric</legend>
        {chartMetrics.map((option) => (
          <label className="cms-commerce-check" key={option.id}>
            <input
              type="radio"
              name="category-sales-chart-metric"
              value={option.id}
              checked={metric === option.id}
              onChange={() => setMetric(option.id)}
            />
            {option.label}
          </label>
        ))}
      </fieldset>
      {metric === "netSales" && currencies.length > 0 ? (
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
            name="category-sales-chart-type"
            value="line"
            checked={chartType === "line"}
            onChange={() => setChartType("line")}
          />
          Line
        </label>
        <label className="cms-commerce-check">
          <input
            type="radio"
            name="category-sales-chart-type"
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
      {tooManyDays ? (
        <p role="status">
          Daily charting supports up to {maxDailyChartDays} days. Shorten the date range to view
          this chart.
        </p>
      ) : chartData === null ? (
        <p role="alert">Category sales chart data is unavailable or exceeds supported totals.</p>
      ) : chartData.dates.length === 0 ? (
        <p role="status">No daily chart data is available for this date range.</p>
      ) : (
        <>
          <figure className="cms-commerce-chart">
            <figcaption>
              {metricLabel}
              {metric === "netSales" && selectedCurrency ? ` (${selectedCurrency})` : ""} by day
            </figcaption>
            <svg
              aria-label={`${metricLabel} by day from ${current.startDate} through ${current.endDate}`}
              className="cms-commerce-chart-svg"
              role="img"
              viewBox={`0 0 ${width} ${height}`}
            >
              <line
                className="cms-commerce-chart-axis"
                x1={left}
                x2={width - right}
                y1={top + plotHeight}
                y2={top + plotHeight}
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
                        left + index * bandWidth + seriesIndex * (bandWidth / visibleSeries.length);
                      const y = pointY(value);
                      return (
                        <rect
                          className={`cms-commerce-chart-bar cms-commerce-chart-bar--${series.period}`}
                          height={top + plotHeight - y}
                          key={`${series.id}:${index}`}
                          width={barWidth}
                          x={x}
                          y={y}
                        />
                      );
                    }),
                  )}
              {chartData.dates.map((date, index) =>
                index % xLabelStride === 0 || index === chartData.dates.length - 1 ? (
                  <text
                    className="cms-commerce-chart-date"
                    key={date}
                    x={pointX(index)}
                    y={height - 12}
                  >
                    {date}
                  </text>
                ) : null,
              )}
            </svg>
          </figure>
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
                  Daily {metricLabel.toLocaleLowerCase()} values in store-local order placement
                  dates
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Date</th>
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
                      <th scope="row">{date}</th>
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
