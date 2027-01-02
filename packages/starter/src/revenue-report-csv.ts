type RevenueReport = {
  startDate: string;
  endDate: string;
  timeZone: string;
  dateBasis: "order_placement" | "payment_recorded" | "completion_recorded";
  interval: "day" | "week" | "month" | "quarter" | "year";
  totalsByCurrency: ReadonlyArray<{
    currency: string;
    orders: number;
    ordersMissingSnapshot: number;
    ordersMissingRefundAllocation: number;
    ordersWithUnsupportedFees: number;
    ordersMissingItemQuantity: number;
    ordersMissingCouponIdentity: number;
    complete: boolean;
    itemsSold: number | null;
    couponCount: number | null;
    grossSales: number | null;
    returns: number | null;
    coupons: number | null;
    netSales: number | null;
    taxes: number | null;
    shipping: number | null;
    totalSales: number | null;
  }>;
  segments?: ReadonlyArray<{
    segmentId: string;
    segmentLabel: string;
    totalsByCurrency: ReadonlyArray<RevenueReport["totalsByCurrency"][number]>;
  }>;
  totalsByInterval: ReadonlyArray<{
    intervalStart: string;
    totalsByCurrency: ReadonlyArray<RevenueReport["totalsByCurrency"][number]>;
    segments?: ReadonlyArray<NonNullable<RevenueReport["segments"]>[number]>;
  }>;
};

const cell = (value: string | number | null) => {
  const text = value === null ? "" : String(value);
  const safe = typeof value === "string" && /^[\s]*[=+@-]/.test(text) ? `'${text}` : text;
  return '"' + safe.replaceAll('"', '""') + '"';
};

/** Export only already authorized totals. Monetary values remain in minor units. */
export function revenueReportCsv(report: RevenueReport) {
  const rows: Array<Array<string | number | null>> = [
    [
      "Start date",
      "End date",
      "Row type",
      "Interval",
      "Interval date",
      "Time zone",
      "Date type",
      "Currency",
      "Orders",
      "Complete",
      "Orders missing snapshots",
      "Orders missing refund allocation",
      "Orders with unsupported fees",
      "Orders missing item quantities",
      "Orders missing coupon identity",
      "Items sold",
      "Coupons used",
      "Gross sales (minor units)",
      "Returns (minor units)",
      "Coupons (minor units)",
      "Net sales (minor units)",
      "Taxes (minor units)",
      "Shipping (minor units)",
      "Total sales (minor units)",
      "Segment ID",
      "Segment label",
    ],
  ];
  for (const total of report.totalsByCurrency) {
    rows.push([
      report.startDate,
      report.endDate,
      "summary",
      report.interval,
      null,
      report.timeZone,
      report.dateBasis === "payment_recorded"
        ? "paid"
        : report.dateBasis === "completion_recorded"
          ? "completed"
          : "created",
      total.currency,
      total.orders,
      String(total.complete),
      total.ordersMissingSnapshot,
      total.ordersMissingRefundAllocation,
      total.ordersWithUnsupportedFees,
      total.ordersMissingItemQuantity,
      total.ordersMissingCouponIdentity,
      total.itemsSold,
      total.couponCount,
      total.grossSales,
      total.returns,
      total.coupons,
      total.netSales,
      total.taxes,
      total.shipping,
      total.totalSales,
    ]);
  }
  for (const segment of report.segments ?? []) {
    for (const total of segment.totalsByCurrency) {
      rows.push([
        report.startDate,
        report.endDate,
        "segment",
        report.interval,
        null,
        report.timeZone,
        report.dateBasis === "payment_recorded"
          ? "paid"
          : report.dateBasis === "completion_recorded"
            ? "completed"
            : "created",
        total.currency,
        total.orders,
        String(total.complete),
        total.ordersMissingSnapshot,
        total.ordersMissingRefundAllocation,
        total.ordersWithUnsupportedFees,
        total.ordersMissingItemQuantity,
        total.ordersMissingCouponIdentity,
        total.itemsSold,
        total.couponCount,
        total.grossSales,
        total.returns,
        total.coupons,
        total.netSales,
        total.taxes,
        total.shipping,
        total.totalSales,
        segment.segmentId,
        segment.segmentLabel,
      ]);
    }
  }
  for (const period of report.totalsByInterval) {
    if (period.totalsByCurrency.length === 0) {
      rows.push([
        report.startDate,
        report.endDate,
        "interval",
        report.interval,
        period.intervalStart,
        report.timeZone,
        report.dateBasis === "payment_recorded"
          ? "paid"
          : report.dateBasis === "completion_recorded"
            ? "completed"
            : "created",
        null,
        0,
        "true",
        0,
        0,
        0,
        0,
        0,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
      ]);
      continue;
    }
    for (const total of period.totalsByCurrency) {
      rows.push([
        report.startDate,
        report.endDate,
        "interval",
        report.interval,
        period.intervalStart,
        report.timeZone,
        report.dateBasis === "payment_recorded"
          ? "paid"
          : report.dateBasis === "completion_recorded"
            ? "completed"
            : "created",
        total.currency,
        total.orders,
        String(total.complete),
        total.ordersMissingSnapshot,
        total.ordersMissingRefundAllocation,
        total.ordersWithUnsupportedFees,
        total.ordersMissingItemQuantity,
        total.ordersMissingCouponIdentity,
        total.itemsSold,
        total.couponCount,
        total.grossSales,
        total.returns,
        total.coupons,
        total.netSales,
        total.taxes,
        total.shipping,
        total.totalSales,
      ]);
    }
    for (const segment of period.segments ?? []) {
      for (const total of segment.totalsByCurrency) {
        rows.push([
          report.startDate,
          report.endDate,
          "segment_interval",
          report.interval,
          period.intervalStart,
          report.timeZone,
          report.dateBasis === "payment_recorded"
            ? "paid"
            : report.dateBasis === "completion_recorded"
              ? "completed"
              : "created",
          total.currency,
          total.orders,
          String(total.complete),
          total.ordersMissingSnapshot,
          total.ordersMissingRefundAllocation,
          total.ordersWithUnsupportedFees,
          total.ordersMissingItemQuantity,
          total.ordersMissingCouponIdentity,
          total.itemsSold,
          total.couponCount,
          total.grossSales,
          total.returns,
          total.coupons,
          total.netSales,
          total.taxes,
          total.shipping,
          total.totalSales,
          segment.segmentId,
          segment.segmentLabel,
        ]);
      }
    }
  }
  return (
    rows
      .map((row) => [...row, ...Array.from({ length: Math.max(0, 26 - row.length) }, () => null)])
      .map((row) => row.map(cell).join(","))
      .join("\r\n") + "\r\n"
  );
}
