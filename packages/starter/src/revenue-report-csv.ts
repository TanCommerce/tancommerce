type RevenueReport = {
  startDate: string;
  endDate: string;
  timeZone: string;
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
  dailyTotalsByDate: ReadonlyArray<{
    date: string;
    totalsByCurrency: ReadonlyArray<RevenueReport["totalsByCurrency"][number]>;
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
      "Interval date",
      "Time zone",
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
    ],
  ];
  for (const total of report.totalsByCurrency) {
    rows.push([
      report.startDate,
      report.endDate,
      "summary",
      null,
      report.timeZone,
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
  for (const day of report.dailyTotalsByDate) {
    for (const total of day.totalsByCurrency) {
      rows.push([
        report.startDate,
        report.endDate,
        "daily",
        day.date,
        report.timeZone,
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
  }
  return rows.map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n";
}
