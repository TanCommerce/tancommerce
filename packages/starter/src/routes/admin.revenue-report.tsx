import { hasPermission } from "@tanstack/cms-core";
import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { useState } from "react";
import { formatMoney } from "tancommerce/money";
import { z } from "zod";
import { AdminDataTable } from "../admin-data-table.tsx";
import { cmsCheckoutRequest } from "../checkout-host.ts";
import { privateHeaders } from "../checkout-client.ts";
import { revenueReportCsv } from "../revenue-report-csv.ts";
import { getSalesReportChartIntervals } from "../category-sales-report-chart.ts";
import { getSalesReportComparisonDateRange } from "../sales-report-date-comparison.ts";
import { SalesReportChart } from "../sales-report-chart-view.tsx";
import { buildRevenueIndicatorMetrics } from "../revenue-report-metrics.ts";
import type { SalesReportChartMetric } from "../category-sales-report-chart.ts";
import "../admin-commerce.css";

const searchSchema = z.object({
  startDate: z.iso.date().optional(),
  endDate: z.iso.date().optional(),
  interval: z.enum(["day", "week", "month", "quarter", "year"]).default("day"),
  dateType: z.enum(["created", "paid", "completed"]).default("paid"),
  segmentBy: z.enum(["coupon", "product"]).optional(),
  compareTo: z.enum(["previous_period", "previous_year"]).optional(),
});
const amount = z.int().safe().nullable();
const currencyTotalSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  orders: z.int().nonnegative(),
  ordersMissingSnapshot: z.int().nonnegative(),
  ordersMissingRefundAllocation: z.int().nonnegative(),
  ordersWithUnsupportedFees: z.int().nonnegative(),
  ordersMissingItemQuantity: z.int().nonnegative(),
  ordersMissingCouponIdentity: z.int().nonnegative(),
  complete: z.boolean(),
  itemsSold: z.int().safe().nullable(),
  couponCount: z.int().nonnegative().nullable(),
  grossSales: amount,
  returns: amount,
  coupons: amount,
  netSales: amount,
  taxes: amount,
  shipping: amount,
  totalSales: amount,
});
const segmentSchema = z.object({
  segmentId: z.string().min(1),
  segmentLabel: z.string().min(1),
  totalsByCurrency: z.array(currencyTotalSchema),
});
const reportSchema = z.object({
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  timeZone: z.string().min(1),
  dateBasis: z.enum(["order_placement", "payment_recorded", "completion_recorded"]),
  refundDateBasis: z.literal("refund_event_date"),
  complete: z.boolean(),
  interval: z.enum(["day", "week", "month", "quarter", "year"]),
  totalsByCurrency: z.array(currencyTotalSchema),
  totalsByInterval: z.array(
    z.object({
      intervalStart: z.iso.date(),
      complete: z.boolean(),
      totalsByCurrency: z.array(currencyTotalSchema),
      segments: z.array(segmentSchema).optional(),
    }),
  ),
  segments: z.array(segmentSchema).optional(),
  dailyTotalsByDate: z
    .array(
      z.object({
        date: z.iso.date(),
        complete: z.boolean(),
        totalsByCurrency: z.array(currencyTotalSchema),
      }),
    )
    .default([]),
  hourlyTotalsBySlot: z
    .array(
      z.object({
        hour: z.string().regex(/^\d{2}:00$/),
        utcOffset: z.string().regex(/^[+-]\d{2}:\d{2}$/),
        totalsByCurrency: z.array(currencyTotalSchema),
      }),
    )
    .default([]),
  hourlyTotalsByHour: z
    .array(
      z.object({
        hour: z.string().regex(/^\d{2}:00$/),
        totalsByCurrency: z.array(currencyTotalSchema),
      }),
    )
    .default([]),
});

async function loadReport(request: Request, input: z.infer<typeof searchSchema>) {
  if (!input.startDate && !input.endDate) {
    return {
      report: null,
      comparisonReport: null,
      comparisonUnavailable: false,
      reportUnavailable: false,
    };
  }
  if (!input.startDate || !input.endDate || input.startDate > input.endDate) {
    return {
      report: null,
      comparisonReport: null,
      comparisonUnavailable: false,
      reportUnavailable: true,
    };
  }
  try {
    const { compareTo, ...reportInput } = input;
    const response = await cmsCheckoutRequest(request, "tancommerceGetRevenueReport", reportInput);
    if (!response.ok) {
      return {
        report: null,
        comparisonReport: null,
        comparisonUnavailable: false,
        reportUnavailable: true,
      };
    }
    const parsed = z.object({ result: reportSchema }).safeParse(await response.json());
    if (!parsed.success) {
      return {
        report: null,
        comparisonReport: null,
        comparisonUnavailable: false,
        reportUnavailable: true,
      };
    }
    const report = parsed.data.result;
    if (!compareTo) {
      return {
        report,
        comparisonReport: null,
        comparisonUnavailable: false,
        reportUnavailable: false,
      };
    }
    const comparisonRange = getSalesReportComparisonDateRange(
      { startDate: input.startDate, endDate: input.endDate },
      compareTo,
    );
    if (!comparisonRange) {
      return {
        report,
        comparisonReport: null,
        comparisonUnavailable: true,
        reportUnavailable: false,
      };
    }
    try {
      const comparisonResponse = await cmsCheckoutRequest(request, "tancommerceGetRevenueReport", {
        ...reportInput,
        ...comparisonRange,
      });
      if (!comparisonResponse.ok) {
        return {
          report,
          comparisonReport: null,
          comparisonUnavailable: true,
          reportUnavailable: false,
        };
      }
      const comparisonParsed = z
        .object({ result: reportSchema })
        .safeParse(await comparisonResponse.json());
      return comparisonParsed.success
        ? {
            report,
            comparisonReport: comparisonParsed.data.result,
            comparisonUnavailable: false,
            reportUnavailable: false,
          }
        : { report, comparisonReport: null, comparisonUnavailable: true, reportUnavailable: false };
    } catch {
      return {
        report,
        comparisonReport: null,
        comparisonUnavailable: true,
        reportUnavailable: false,
      };
    }
  } catch {
    return {
      report: null,
      comparisonReport: null,
      comparisonUnavailable: false,
      reportUnavailable: true,
    };
  }
}

const load = createServerFn({ method: "GET" })
  .validator(searchSchema)
  .handler(async ({ data }) => loadReport(getRequest(), data));

export const Route = createFileRoute("/admin/revenue-report")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => load({ data: deps }),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Revenue report · Admin" }] }),
  component: RevenueReportScreen,
});

function displayAmount(value: number | null, currency: string) {
  return value === null ? "Unavailable" : formatMoney({ amount: value, currency });
}

function formatRevenueIndicatorValue(value: number | null, currency?: string) {
  if (value === null) {
    return "Unavailable";
  }
  return currency
    ? formatMoney({ amount: value, currency })
    : new Intl.NumberFormat().format(value);
}

function formatRevenueIndicatorChange(ratio: number) {
  return new Intl.NumberFormat(undefined, {
    style: "percent",
    maximumFractionDigits: 1,
    signDisplay: "exceptZero",
  }).format(ratio);
}

function RevenueReportScreen() {
  const { report, reportUnavailable, comparisonReport, comparisonUnavailable } =
    Route.useLoaderData();
  const search = Route.useSearch();
  const { session } = Route.useRouteContext();
  const [requestedChartMetric, setRequestedChartMetric] =
    useState<SalesReportChartMetric>("totalSales");
  const canRead =
    (session.isAdmin || session.role === "editor") &&
    !session.agent &&
    !session.scope?.apiKeyId &&
    !session.scope?.collections &&
    hasPermission(session, "content.read");
  const intervalOptions =
    search.startDate && search.endDate && search.startDate <= search.endDate
      ? getSalesReportChartIntervals(search.startDate, search.endDate)
      : (["day", "week", "month", "quarter", "year"] as const);
  const chartReports = [report, comparisonReport].filter(
    (value) => value !== null && value !== undefined,
  );
  const chartMetricOptions = report
    ? [
        ...(chartReports.some((value) =>
          (value.dailyTotalsByDate ?? []).some((day) =>
            day.totalsByCurrency.some((total) => total.itemsSold === null),
          ),
        )
          ? []
          : [{ id: "itemsSold" as const, label: "Items sold" }]),
        ...(chartReports.some((value) =>
          (value.dailyTotalsByDate ?? []).some((day) =>
            day.totalsByCurrency.some((total) => total.grossSales === null),
          ),
        )
          ? []
          : [{ id: "grossSales" as const, label: "Gross sales" }]),
        ...(chartReports.some((value) =>
          (value.dailyTotalsByDate ?? []).some((day) =>
            day.totalsByCurrency.some((total) => total.returns === null),
          ),
        )
          ? []
          : [{ id: "returns" as const, label: "Returns" }]),
        ...(chartReports.some((value) =>
          (value.dailyTotalsByDate ?? []).some((day) =>
            day.totalsByCurrency.some((total) => total.coupons === null),
          ),
        )
          ? []
          : [{ id: "coupons" as const, label: "Coupons" }]),
        ...(chartReports.some((value) =>
          (value.dailyTotalsByDate ?? []).some((day) =>
            day.totalsByCurrency.some((total) => total.netSales === null),
          ),
        )
          ? []
          : [{ id: "netSales" as const, label: "Net sales" }]),
        ...(chartReports.some((value) =>
          (value.dailyTotalsByDate ?? []).some((day) =>
            day.totalsByCurrency.some((total) => total.taxes === null),
          ),
        )
          ? []
          : [{ id: "taxes" as const, label: "Taxes" }]),
        ...(chartReports.some((value) =>
          (value.dailyTotalsByDate ?? []).some((day) =>
            day.totalsByCurrency.some((total) => total.shipping === null),
          ),
        )
          ? []
          : [{ id: "shipping" as const, label: "Shipping" }]),
        ...(chartReports.some((value) =>
          (value.dailyTotalsByDate ?? []).some((day) =>
            day.totalsByCurrency.some((total) => total.totalSales === null),
          ),
        )
          ? []
          : [{ id: "totalSales" as const, label: "Total sales" }]),
        { id: "orders" as const, label: "Orders" },
      ]
    : [{ id: "orders" as const, label: "Orders" }];
  const activeChartMetric = chartMetricOptions.some((option) => option.id === requestedChartMetric)
    ? requestedChartMetric
    : (chartMetricOptions[0]?.id ?? "orders");
  const indicatorMetrics = report
    ? buildRevenueIndicatorMetrics(
        report.totalsByCurrency,
        comparisonReport?.totalsByCurrency,
        Boolean(report.complete && comparisonReport?.complete),
      )
    : [];
  const revenueChartData = report
    ? {
        startDate: report.startDate,
        endDate: report.endDate,
        timeZone: report.timeZone,
        dailyTotalsByCurrency: (report.dailyTotalsByDate ?? []).flatMap(
          ({ date, totalsByCurrency }) =>
            totalsByCurrency.map((total) => ({
              date,
              currency: total.currency,
              itemsSold: total.itemsSold ?? 0,
              netSales: total.netSales ?? 0,
              orders: total.orders,
              grossSales: total.grossSales ?? 0,
              returns: total.returns ?? 0,
              coupons: total.coupons ?? 0,
              taxes: total.taxes ?? 0,
              shipping: total.shipping ?? 0,
              totalSales: total.totalSales ?? 0,
            })),
        ),
        hourlyTotalsBySlot: ((report.hourlyTotalsByHour?.length ?? 0) > 0
          ? report.hourlyTotalsByHour
          : (report.hourlyTotalsBySlot ?? [])
        ).map((slot) => ({
          hour: slot.hour,
          totalsByCurrency: slot.totalsByCurrency.map((total) => ({
            currency: total.currency,
            itemsSold: total.itemsSold ?? 0,
            netSales: total.netSales ?? 0,
            orders: total.orders,
            grossSales: total.grossSales ?? 0,
            returns: total.returns ?? 0,
            coupons: total.coupons ?? 0,
            taxes: total.taxes ?? 0,
            shipping: total.shipping ?? 0,
            totalSales: total.totalSales ?? 0,
          })),
        })),
      }
    : null;
  const comparisonChartData = comparisonReport
    ? {
        startDate: comparisonReport.startDate,
        endDate: comparisonReport.endDate,
        timeZone: comparisonReport.timeZone,
        dailyTotalsByCurrency: (comparisonReport.dailyTotalsByDate ?? []).flatMap(
          ({ date, totalsByCurrency }) =>
            totalsByCurrency.map((total) => ({
              date,
              currency: total.currency,
              itemsSold: total.itemsSold ?? 0,
              netSales: total.netSales ?? 0,
              orders: total.orders,
              grossSales: total.grossSales ?? 0,
              returns: total.returns ?? 0,
              coupons: total.coupons ?? 0,
              taxes: total.taxes ?? 0,
              shipping: total.shipping ?? 0,
              totalSales: total.totalSales ?? 0,
            })),
        ),
        hourlyTotalsBySlot: ((comparisonReport.hourlyTotalsByHour?.length ?? 0) > 0
          ? comparisonReport.hourlyTotalsByHour
          : (comparisonReport.hourlyTotalsBySlot ?? [])
        ).map((slot) => ({
          hour: slot.hour,
          totalsByCurrency: slot.totalsByCurrency.map((total) => ({
            currency: total.currency,
            itemsSold: total.itemsSold ?? 0,
            netSales: total.netSales ?? 0,
            orders: total.orders,
            grossSales: total.grossSales ?? 0,
            returns: total.returns ?? 0,
            coupons: total.coupons ?? 0,
            taxes: total.taxes ?? 0,
            shipping: total.shipping ?? 0,
            totalSales: total.totalSales ?? 0,
          })),
        })),
      }
    : null;
  const revenueChartDateDescription =
    report?.dateBasis === "payment_recorded"
      ? "order payment dates and refund event dates"
      : report?.dateBasis === "completion_recorded"
        ? "order completion dates and refund event dates"
        : "order creation dates and refund event dates";
  const content = (
    <main className="cms-commerce-admin">
      <h1>Revenue report</h1>
      <p>
        Saved product sales, coupons, tax, shipping and confirmed refunds, grouped by currency.
        Refunds use their recorded event date. Orders with incomplete money evidence or unsupported
        fees have unavailable totals.
      </p>
      <form method="get" action="/admin/revenue-report" role="search">
        <label htmlFor="revenue-start">From date</label>
        <input
          id="revenue-start"
          type="date"
          name="startDate"
          required
          defaultValue={search.startDate}
        />
        <label htmlFor="revenue-end">Through date</label>
        <input id="revenue-end" type="date" name="endDate" required defaultValue={search.endDate} />
        <label htmlFor="revenue-date-type">Order date</label>
        <select id="revenue-date-type" name="dateType" defaultValue={search.dateType}>
          <option value="created">Date created</option>
          <option value="paid">Date paid</option>
          <option value="completed">Date completed</option>
        </select>
        <label htmlFor="revenue-interval">Group by</label>
        <select id="revenue-interval" name="interval" defaultValue={search.interval}>
          {intervalOptions.map((interval) => (
            <option key={interval} value={interval}>
              {interval[0]?.toUpperCase()}
              {interval.slice(1)}
            </option>
          ))}
        </select>
        <label htmlFor="revenue-segment-by">Segment by</label>
        <select id="revenue-segment-by" name="segmentBy" defaultValue={search.segmentBy ?? ""}>
          <option value="">No segmentation</option>
          <option value="coupon">Coupon</option>
          <option value="product">Product</option>
        </select>
        {search.segmentBy === "product" ? (
          <p>
            Product totals require saved line discounts and tax allocations. Product refund rows are
            not yet available, and shared shipping amounts are rounded to the currency minor unit.
          </p>
        ) : null}
        <label htmlFor="revenue-compare">Compare with</label>
        <select id="revenue-compare" name="compareTo" defaultValue={search.compareTo ?? ""}>
          <option value="">No comparison</option>
          <option value="previous_period">Previous period</option>
          <option value="previous_year">Previous year</option>
        </select>
        <button type="submit">Run revenue report</button>
      </form>
      {reportUnavailable ? (
        <p role="alert">
          Revenue report is unavailable for these dates. Check staff access and reload.
        </p>
      ) : report ? (
        <>
          <p>
            Orders{" "}
            {report.dateBasis === "payment_recorded"
              ? "paid"
              : report.dateBasis === "completion_recorded"
                ? "completed"
                : "created"}{" "}
            from {report.startDate} through {report.endDate} ({report.timeZone}).
          </p>
          {revenueChartData ? (
            <SalesReportChart
              current={revenueChartData}
              comparison={comparisonChartData ?? undefined}
              title="Revenue trends"
              description="Whole-store revenue indicators."
              dateDescription={revenueChartDateDescription}
              headingId="revenue-trends-heading"
              metricOptions={chartMetricOptions}
              intervalOptions={intervalOptions}
              selectedMetric={activeChartMetric}
              onMetricChange={setRequestedChartMetric}
            />
          ) : null}
          {!report.complete && (
            <p role="alert">
              The report is incomplete. It does not estimate missing sales, refund allocations, or
              fee amounts. Unavailable totals remain blank.
            </p>
          )}
          {comparisonUnavailable ? (
            <p role="status">The requested comparison period is unavailable.</p>
          ) : null}
          <section aria-labelledby="revenue-indicators-heading">
            <h2 id="revenue-indicators-heading">Revenue performance indicators</h2>
            <p>
              Monetary values stay separate by currency. Select an indicator to change the trend
              chart. Changes are shown only when both report periods are complete.
            </p>
            <div className="cms-commerce-summary-grid">
              {indicatorMetrics.map((indicator) => {
                const isAvailable = chartMetricOptions.some(
                  (option) => option.id === indicator.metric,
                );
                return (
                  <article className="cms-commerce-summary-card" key={indicator.id}>
                    <h3>
                      <button
                        type="button"
                        aria-pressed={activeChartMetric === indicator.metric}
                        disabled={!isAvailable}
                        onClick={() => setRequestedChartMetric(indicator.metric)}
                      >
                        {indicator.label}
                        {indicator.currency ? ` (${indicator.currency})` : ""}
                      </button>
                    </h3>
                    <dl>
                      <div>
                        <dt>Current period</dt>
                        <dd>
                          {formatRevenueIndicatorValue(indicator.current, indicator.currency)}
                        </dd>
                      </div>
                      {indicator.comparison !== null ? (
                        <div>
                          <dt>Comparison period</dt>
                          <dd>
                            {formatRevenueIndicatorValue(indicator.comparison, indicator.currency)}
                          </dd>
                        </div>
                      ) : null}
                    </dl>
                    {indicator.change.status === "calculated" ? (
                      <p>
                        Change from comparison period{" "}
                        <strong>{formatRevenueIndicatorChange(indicator.change.ratio)}</strong>
                      </p>
                    ) : indicator.change.status === "new" ? (
                      <p>New in current period</p>
                    ) : indicator.change.status === "incomplete" ? (
                      <p>Percentage change unavailable because source data is incomplete.</p>
                    ) : null}
                  </article>
                );
              })}
            </div>
          </section>
          {report.totalsByCurrency.length > 0 && (
            <p>
              <a
                download="revenue-report.csv"
                href={`data:text/csv;charset=utf-8,${encodeURIComponent(revenueReportCsv(report))}`}
              >
                Download report CSV
              </a>
            </p>
          )}
          <AdminDataTable
            caption="Saved revenue by currency"
            rows={report.totalsByCurrency}
            getRowId={(row) => row.currency}
            columns={[
              { id: "currency", label: "Currency", render: (row) => row.currency },
              { id: "orders", label: "Orders", render: (row) => row.orders },
              {
                id: "items",
                label: "Items sold",
                render: (row) => row.itemsSold ?? "Unavailable",
              },
              {
                id: "coupon-count",
                label: "Coupons used",
                render: (row) => row.couponCount ?? "Unavailable",
              },
              {
                id: "gross",
                label: "Gross sales",
                render: (row) => displayAmount(row.grossSales, row.currency),
              },
              {
                id: "returns",
                label: "Returns",
                render: (row) => displayAmount(row.returns, row.currency),
              },
              {
                id: "coupons",
                label: "Coupons",
                render: (row) => displayAmount(row.coupons, row.currency),
              },
              {
                id: "net",
                label: "Net sales",
                render: (row) => displayAmount(row.netSales, row.currency),
              },
              {
                id: "taxes",
                label: "Taxes",
                render: (row) => displayAmount(row.taxes, row.currency),
              },
              {
                id: "shipping",
                label: "Shipping",
                render: (row) => displayAmount(row.shipping, row.currency),
              },
              {
                id: "total",
                label: "Total sales",
                render: (row) => displayAmount(row.totalSales, row.currency),
              },
            ]}
          />
          {report.segments?.length ? (
            <AdminDataTable
              caption={`Revenue by ${search.segmentBy ?? "segment"}`}
              rows={report.segments.flatMap((segment) =>
                segment.totalsByCurrency.map((total) => ({
                  segmentId: segment.segmentId,
                  segmentLabel: segment.segmentLabel,
                  ...total,
                })),
              )}
              getRowId={(row) => `${row.segmentId}:${row.currency}`}
              columns={[
                {
                  id: "segment",
                  label: search.segmentBy === "product" ? "Product" : "Coupon",
                  render: (row) => row.segmentLabel,
                },
                { id: "currency", label: "Currency", render: (row) => row.currency },
                { id: "orders", label: "Orders", render: (row) => row.orders },
                {
                  id: "items",
                  label: "Items sold",
                  render: (row) => row.itemsSold ?? "Unavailable",
                },
                {
                  id: "coupon-count",
                  label: "Coupons used",
                  render: (row) => row.couponCount ?? "Unavailable",
                },
                {
                  id: "coupons",
                  label: "Coupon value",
                  render: (row) => displayAmount(row.coupons, row.currency),
                },
                {
                  id: "gross",
                  label: "Gross sales",
                  render: (row) => displayAmount(row.grossSales, row.currency),
                },
                {
                  id: "net",
                  label: "Net sales",
                  render: (row) => displayAmount(row.netSales, row.currency),
                },
                {
                  id: "total",
                  label: "Total sales",
                  render: (row) => displayAmount(row.totalSales, row.currency),
                },
              ]}
            />
          ) : null}
          {report.totalsByInterval.length > 0 && (
            <AdminDataTable
              caption={`Revenue by ${report.interval}`}
              rows={report.totalsByInterval.flatMap((period) =>
                period.totalsByCurrency.map((total) => ({ date: period.intervalStart, ...total })),
              )}
              getRowId={(row) => `${row.date}:${row.currency}`}
              columns={[
                { id: "date", label: "Period start", render: (row) => row.date },
                { id: "currency", label: "Currency", render: (row) => row.currency },
                { id: "orders", label: "Orders", render: (row) => row.orders },
                {
                  id: "items",
                  label: "Items sold",
                  render: (row) => row.itemsSold ?? "Unavailable",
                },
                {
                  id: "coupon-count",
                  label: "Coupons used",
                  render: (row) => row.couponCount ?? "Unavailable",
                },
                {
                  id: "gross",
                  label: "Gross sales",
                  render: (row) => displayAmount(row.grossSales, row.currency),
                },
                {
                  id: "net",
                  label: "Net sales",
                  render: (row) => displayAmount(row.netSales, row.currency),
                },
                {
                  id: "total",
                  label: "Total sales",
                  render: (row) => displayAmount(row.totalSales, row.currency),
                },
              ]}
            />
          )}
          {report.totalsByInterval.some((period) => period.segments?.length) ? (
            <AdminDataTable
              caption={`Revenue by ${search.segmentBy === "product" ? "product" : "coupon"} and ${report.interval}`}
              rows={report.totalsByInterval.flatMap((period) =>
                (period.segments ?? []).flatMap((segment) =>
                  segment.totalsByCurrency.map((total) => ({
                    date: period.intervalStart,
                    segmentId: segment.segmentId,
                    segmentLabel: segment.segmentLabel,
                    ...total,
                  })),
                ),
              )}
              getRowId={(row) => `${row.date}:${row.segmentId}:${row.currency}`}
              columns={[
                { id: "date", label: "Period start", render: (row) => row.date },
                {
                  id: "segment",
                  label: search.segmentBy === "product" ? "Product" : "Coupon",
                  render: (row) => row.segmentLabel,
                },
                { id: "currency", label: "Currency", render: (row) => row.currency },
                { id: "orders", label: "Orders", render: (row) => row.orders },
                {
                  id: "items",
                  label: "Items sold",
                  render: (row) => row.itemsSold ?? "Unavailable",
                },
                {
                  id: "coupons",
                  label: "Coupon value",
                  render: (row) => displayAmount(row.coupons, row.currency),
                },
                {
                  id: "net",
                  label: "Net sales",
                  render: (row) => displayAmount(row.netSales, row.currency),
                },
                {
                  id: "total",
                  label: "Total sales",
                  render: (row) => displayAmount(row.totalSales, row.currency),
                },
              ]}
            />
          ) : null}
          {report.totalsByInterval
            .filter((period) => period.totalsByCurrency.length === 0)
            .map((period) => (
              <p key={period.intervalStart} role="status">
                {period.intervalStart}: No orders for this period.
              </p>
            ))}
          {!report.totalsByCurrency.length && <p role="status">No eligible orders were found.</p>}
        </>
      ) : (
        <p role="status">Choose a date range to run the report.</p>
      )}
    </main>
  );
  return canRead ? <AdminShell>{content}</AdminShell> : content;
}
