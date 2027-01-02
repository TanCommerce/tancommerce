// @vitest-environment jsdom
import { normalizeSession } from "@tanstack/cms-core";
import { CmsAuthProvider } from "@tanstack/cms-ui-react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import "./checkout-host-fixture.ts";

const { Route } = await import("../src/routes/admin.revenue-report.tsx");
const session = normalizeSession({
  id: "staff-1",
  name: "Store Admin",
  email: "staff@example.test",
  role: "admin",
  permissions: ["content.read"],
});

function renderReport(
  result: ReturnType<typeof Route.useLoaderData>,
  search: ReturnType<typeof Route.useSearch> = {},
) {
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue(search);
  vi.spyOn(Route, "useLoaderData").mockReturnValue(result);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Revenue report route has no component");
  }
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
  render(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(CmsAuthProvider, {
        initialSession: session,
        // oxlint-disable-next-line react/no-children-prop
        children: createElement(Screen),
      }),
    }),
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("explains current product segment allocation limits", () => {
  renderReport(
    {
      reportUnavailable: false,
      report: null,
      comparisonReport: null,
      comparisonUnavailable: false,
    },
    { segmentBy: "product" },
  );

  expect(
    screen.getByText(/Product totals require saved line discounts and tax allocations/),
  ).toBeTruthy();
  expect(screen.getByRole("option", { name: "Product" })).toBeTruthy();
});

it("shows currency totals and explicitly warns when source snapshots are incomplete", () => {
  renderReport({
    reportUnavailable: false,
    report: {
      startDate: "2026-12-20",
      endDate: "2026-12-20",
      timeZone: "UTC",
      dateBasis: "order_placement",
      refundDateBasis: "refund_event_date",
      complete: false,
      interval: "day",
      totalsByInterval: [
        {
          intervalStart: "2026-12-20",
          complete: false,
          totalsByCurrency: [
            {
              currency: "USD",
              orders: 1,
              ordersMissingSnapshot: 1,
              ordersMissingRefundAllocation: 0,
              ordersWithUnsupportedFees: 0,
              ordersMissingItemQuantity: 1,
              ordersMissingCouponIdentity: 0,
              complete: false,
              itemsSold: null,
              couponCount: null,
              grossSales: null,
              returns: null,
              coupons: null,
              netSales: null,
              taxes: null,
              shipping: null,
              totalSales: null,
            },
          ],
        },
      ],
      totalsByCurrency: [
        {
          currency: "USD",
          orders: 1,
          ordersMissingSnapshot: 1,
          ordersMissingRefundAllocation: 0,
          ordersWithUnsupportedFees: 0,
          ordersMissingItemQuantity: 1,
          ordersMissingCouponIdentity: 0,
          complete: false,
          itemsSold: null,
          couponCount: null,
          grossSales: null,
          returns: null,
          coupons: null,
          netSales: null,
          taxes: null,
          shipping: null,
          totalSales: null,
        },
      ],
    },
  });
  expect(screen.getByRole("heading", { name: "Revenue report" })).toBeTruthy();
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Group by" }).value).toBe("day");
  expect(screen.getByRole("alert").textContent).toContain("report is incomplete");
  expect(screen.getByRole("table", { name: "Saved revenue by currency" })).toBeTruthy();
  expect(screen.getByRole("table", { name: "Revenue by day" })).toBeTruthy();
  expect(screen.getAllByText("Unavailable").length).toBeGreaterThan(0);
  expect(screen.getByRole("link", { name: "Download report CSV" })).toBeTruthy();
});

it("offers created and paid order date types and labels a paid-date report", () => {
  renderReport(
    {
      reportUnavailable: false,
      report: {
        startDate: "2026-12-21",
        endDate: "2026-12-21",
        timeZone: "UTC",
        dateBasis: "payment_recorded",
        refundDateBasis: "refund_event_date",
        complete: true,
        interval: "day",
        totalsByCurrency: [],
        totalsByInterval: [],
      },
    },
    { dateType: "paid" },
  );
  const dateType = screen.getByRole<HTMLSelectElement>("combobox", { name: "Order date" });
  expect(dateType.value).toBe("paid");
  expect(within(dateType).getByRole("option", { name: "Date created" })).toBeTruthy();
  expect(within(dateType).getByRole("option", { name: "Date paid" })).toBeTruthy();
  expect(within(dateType).getByRole("option", { name: "Date completed" })).toBeTruthy();
  expect(screen.getByText(/Orders paid from 2026-12-21 through 2026-12-21/)).toBeTruthy();
  expect(screen.getByText(/Refunds use their recorded event date/)).toBeTruthy();
});

it("shows coupon-segment totals and interval values when requested", () => {
  const total = {
    currency: "USD",
    orders: 1,
    ordersMissingSnapshot: 0,
    ordersMissingRefundAllocation: 0,
    ordersWithUnsupportedFees: 0,
    ordersMissingItemQuantity: 0,
    ordersMissingCouponIdentity: 0,
    complete: true,
    itemsSold: 1,
    couponCount: 1,
    grossSales: 10_000,
    returns: 0,
    coupons: 1000,
    netSales: 9000,
    taxes: 0,
    shipping: 0,
    totalSales: 9000,
  };
  renderReport(
    {
      reportUnavailable: false,
      report: {
        startDate: "2026-12-20",
        endDate: "2026-12-20",
        timeZone: "UTC",
        dateBasis: "payment_recorded",
        refundDateBasis: "refund_event_date",
        complete: true,
        interval: "day",
        totalsByCurrency: [total],
        segments: [
          {
            segmentId: "SAVE10",
            segmentLabel: "Save10",
            totalsByCurrency: [total],
          },
        ],
        totalsByInterval: [
          {
            intervalStart: "2026-12-20",
            complete: true,
            totalsByCurrency: [total],
            segments: [
              {
                segmentId: "SAVE10",
                segmentLabel: "Save10",
                totalsByCurrency: [total],
              },
            ],
          },
        ],
      },
    },
    { segmentBy: "coupon" },
  );

  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Segment by" }).value).toBe(
    "coupon",
  );
  expect(screen.getByRole("option", { name: "Product" })).toBeTruthy();
  expect(screen.getByRole("table", { name: "Revenue by coupon" })).toBeTruthy();
  expect(screen.getByRole("table", { name: "Revenue by coupon and day" })).toBeTruthy();
  expect(screen.getAllByText("Save10")).toHaveLength(2);
});

it("shows the previous-period Revenue chart series when comparison data is available", () => {
  const total = {
    currency: "USD",
    orders: 1,
    ordersMissingSnapshot: 0,
    ordersMissingRefundAllocation: 0,
    ordersWithUnsupportedFees: 0,
    ordersMissingItemQuantity: 0,
    ordersMissingCouponIdentity: 0,
    complete: true,
    itemsSold: 2,
    couponCount: 0,
    grossSales: 2000,
    returns: 0,
    coupons: 0,
    netSales: 2000,
    taxes: 0,
    shipping: 0,
    totalSales: 2000,
  };
  const report = {
    startDate: "2026-12-20",
    endDate: "2026-12-21",
    timeZone: "UTC",
    dateBasis: "payment_recorded" as const,
    refundDateBasis: "refund_event_date" as const,
    complete: true,
    interval: "day" as const,
    totalsByCurrency: [total],
    totalsByInterval: [{ intervalStart: "2026-12-20", complete: true, totalsByCurrency: [total] }],
    dailyTotalsByDate: [
      { date: "2026-12-20", complete: true, totalsByCurrency: [total] },
      { date: "2026-12-21", complete: true, totalsByCurrency: [total] },
    ],
  };

  renderReport(
    {
      reportUnavailable: false,
      comparisonUnavailable: false,
      report,
      comparisonReport: {
        ...report,
        startDate: "2026-12-18",
        endDate: "2026-12-19",
        dailyTotalsByDate: [
          { date: "2026-12-18", complete: true, totalsByCurrency: [total] },
          { date: "2026-12-19", complete: true, totalsByCurrency: [total] },
        ],
      },
    },
    {
      startDate: report.startDate,
      endDate: report.endDate,
      dateType: "paid",
      compareTo: "previous_period",
    },
  );

  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Compare with" }).value).toBe(
    "previous_period",
  );
  expect(screen.getByRole("checkbox", { name: "Comparison period" })).toHaveProperty(
    "checked",
    true,
  );
  expect(document.querySelector("polyline.cms-commerce-chart-line--comparison")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Revenue performance indicators" })).toBeTruthy();
  const activeTotalSalesIndicator = within(
    screen.getByRole("region", { name: "Revenue performance indicators" }),
  ).getByRole("button", { name: /Total sales \(USD\)/ });
  expect(activeTotalSalesIndicator.getAttribute("aria-pressed")).toBe("true");
  expect(screen.getAllByText("0%").length).toBeGreaterThan(0);
  expect(screen.getByRole("radio", { name: "Gross sales" })).toBeTruthy();
  expect(screen.getByRole("radio", { name: "Returns" })).toBeTruthy();
  expect(screen.getByRole("radio", { name: "Coupons" })).toBeTruthy();
  expect(screen.getByRole("radio", { name: "Taxes" })).toBeTruthy();
  expect(screen.getByRole("radio", { name: "Shipping" })).toBeTruthy();
  expect(screen.getByRole("radio", { name: "Total sales" })).toBeTruthy();
  fireEvent.click(
    within(screen.getByRole("region", { name: "Revenue performance indicators" })).getByRole(
      "button",
      { name: /Gross sales \(USD\)/ },
    ),
  );
  expect(screen.getByRole("radio", { name: "Gross sales" })).toHaveProperty("checked", true);
});

it("shows and preserves report periods when the selected range has no orders", () => {
  renderReport({
    reportUnavailable: false,
    report: {
      startDate: "2026-12-18",
      endDate: "2026-12-20",
      timeZone: "UTC",
      dateBasis: "order_placement",
      refundDateBasis: "refund_event_date",
      complete: true,
      interval: "day",
      totalsByCurrency: [],
      totalsByInterval: [
        { intervalStart: "2026-12-18", complete: true, totalsByCurrency: [] },
        { intervalStart: "2026-12-19", complete: true, totalsByCurrency: [] },
        { intervalStart: "2026-12-20", complete: true, totalsByCurrency: [] },
      ],
    },
  });

  expect(screen.getByText("2026-12-18: No orders for this period.")).toBeTruthy();
  expect(screen.getByText("2026-12-19: No orders for this period.")).toBeTruthy();
  expect(screen.getByText("2026-12-20: No orders for this period.")).toBeTruthy();
});

it("renders a negative item count for a refund-only interval", () => {
  const refundOnly = {
    currency: "USD",
    orders: 0,
    ordersMissingSnapshot: 0,
    ordersMissingRefundAllocation: 0,
    ordersWithUnsupportedFees: 0,
    ordersMissingItemQuantity: 0,
    ordersMissingCouponIdentity: 0,
    complete: true,
    itemsSold: -1,
    couponCount: 0,
    grossSales: 0,
    returns: 900,
    coupons: 0,
    netSales: -900,
    taxes: 0,
    shipping: 0,
    totalSales: -900,
  };

  renderReport({
    reportUnavailable: false,
    report: {
      startDate: "2026-12-20",
      endDate: "2026-12-20",
      timeZone: "UTC",
      dateBasis: "payment_recorded",
      refundDateBasis: "refund_event_date",
      complete: true,
      interval: "day",
      totalsByCurrency: [
        { ...refundOnly, itemsSold: 0, returns: 900, netSales: 100, totalSales: 100 },
      ],
      totalsByInterval: [
        { intervalStart: "2026-12-20", complete: true, totalsByCurrency: [refundOnly] },
      ],
      dailyTotalsByDate: [{ date: "2026-12-20", complete: true, totalsByCurrency: [refundOnly] }],
    },
  });

  const table = screen.getByRole("table", { name: "Revenue by day" });
  expect(within(table).getAllByRole("row")[1]?.textContent).toContain("-1");
  expect(screen.getByRole("heading", { name: "Revenue trends" })).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "Items sold" }));
  expect(screen.getByRole("img", { name: /Items sold by day/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "Bar" }));
  const refundBar = document.querySelector<SVGRectElement>("rect.cms-commerce-chart-bar--current");
  expect(Number(refundBar?.getAttribute("height"))).toBeGreaterThan(0);
});

it("sorts revenue intervals through the shared TanStack admin table", () => {
  const emptyTotal = {
    currency: "USD",
    orders: 0,
    ordersMissingSnapshot: 0,
    ordersMissingRefundAllocation: 0,
    ordersWithUnsupportedFees: 0,
    ordersMissingItemQuantity: 0,
    ordersMissingCouponIdentity: 0,
    complete: true,
    itemsSold: 0,
    couponCount: 0,
    grossSales: 0,
    returns: 0,
    coupons: 0,
    netSales: 0,
    taxes: 0,
    shipping: 0,
    totalSales: 0,
  };
  renderReport({
    reportUnavailable: false,
    report: {
      startDate: "2026-12-20",
      endDate: "2026-12-21",
      timeZone: "UTC",
      dateBasis: "order_placement",
      refundDateBasis: "refund_event_date",
      complete: true,
      interval: "day",
      totalsByCurrency: [{ ...emptyTotal, orders: 3 }],
      totalsByInterval: [
        {
          intervalStart: "2026-12-21",
          complete: true,
          totalsByCurrency: [{ ...emptyTotal, orders: 2 }],
        },
        {
          intervalStart: "2026-12-20",
          complete: true,
          totalsByCurrency: [{ ...emptyTotal, orders: 1 }],
        },
      ],
    },
  });

  const table = screen.getByRole("table", { name: "Revenue by day" });
  expect(within(table).getAllByRole("row")[1]?.textContent).toContain("2026-12-21");
  fireEvent.click(within(table).getByRole("button", { name: "Sort by Period start" }));
  expect(
    within(table)
      .getByRole("columnheader", { name: /Period start/ })
      .getAttribute("aria-sort"),
  ).toBe("ascending");
  expect(within(table).getAllByRole("row")[1]?.textContent).toContain("2026-12-20");
});

it("shows an unavailable state when the staff report cannot be loaded", () => {
  renderReport({ report: null, reportUnavailable: true });
  expect(screen.getByRole("alert").textContent).toContain("Revenue report is unavailable");
});

it("prompts for dates before requesting data", () => {
  renderReport({ report: null, reportUnavailable: false });
  expect(screen.getByRole("status").textContent).toContain("Choose a date range");
});

it("offers store-local hourly intervals for a single-day revenue chart", () => {
  const hourlyTotal = {
    currency: "USD",
    orders: 1,
    ordersMissingSnapshot: 0,
    ordersMissingRefundAllocation: 0,
    ordersWithUnsupportedFees: 0,
    ordersMissingItemQuantity: 0,
    ordersMissingCouponIdentity: 0,
    complete: true,
    itemsSold: 1,
    couponCount: 0,
    grossSales: 1000,
    returns: 0,
    coupons: 0,
    netSales: 1000,
    taxes: 0,
    shipping: 0,
    totalSales: 1000,
  };
  renderReport(
    {
      reportUnavailable: false,
      report: {
        startDate: "2026-12-20",
        endDate: "2026-12-20",
        timeZone: "America/Los_Angeles",
        dateBasis: "payment_recorded",
        refundDateBasis: "refund_event_date",
        complete: true,
        interval: "day",
        totalsByCurrency: [hourlyTotal],
        totalsByInterval: [
          { intervalStart: "2026-12-20", complete: true, totalsByCurrency: [hourlyTotal] },
        ],
        dailyTotalsByDate: [
          { date: "2026-12-20", complete: true, totalsByCurrency: [hourlyTotal] },
        ],
        hourlyTotalsBySlot: [
          {
            hour: "01:00",
            utcOffset: "-08:00",
            totalsByCurrency: [hourlyTotal],
          },
          {
            hour: "02:00",
            utcOffset: "-08:00",
            totalsByCurrency: [
              { ...hourlyTotal, orders: 0, grossSales: 0, netSales: 0, totalSales: 0 },
            ],
          },
        ],
        hourlyTotalsByHour: [
          {
            hour: "01:00",
            totalsByCurrency: [
              { ...hourlyTotal, orders: 2, grossSales: 2000, netSales: 2000, totalSales: 2000 },
            ],
          },
          {
            hour: "02:00",
            totalsByCurrency: [
              { ...hourlyTotal, orders: 0, grossSales: 0, netSales: 0, totalSales: 0 },
            ],
          },
        ],
      },
    },
    { startDate: "2026-12-20", endDate: "2026-12-20" },
  );

  const interval = screen.getByLabelText("Chart interval");
  fireEvent.change(interval, { target: { value: "hour" } });
  expect(screen.getByRole("img", { name: /Total sales by hour/ })).toBeTruthy();
  expect(document.body.textContent).not.toContain("UTC-08:00");
  expect(document.body.textContent).toContain("01:00");
});

it("does not render an empty hourly chart without an observed currency", () => {
  renderReport(
    {
      reportUnavailable: false,
      report: {
        startDate: "2026-12-20",
        endDate: "2026-12-20",
        timeZone: "UTC",
        dateBasis: "payment_recorded",
        refundDateBasis: "refund_event_date",
        complete: true,
        interval: "day",
        totalsByCurrency: [],
        totalsByInterval: [],
        dailyTotalsByDate: [],
        hourlyTotalsBySlot: [{ hour: "00:00", utcOffset: "+00:00", totalsByCurrency: [] }],
      },
    },
    { startDate: "2026-12-20", endDate: "2026-12-20" },
  );

  fireEvent.change(screen.getByLabelText("Chart interval"), { target: { value: "hour" } });
  expect(screen.getByText("No chart data is available for this date range.")).toBeTruthy();
});
