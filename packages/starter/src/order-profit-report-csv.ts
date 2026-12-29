type ProfitReport = {
  startDate: string;
  endDate: string;
  timeZone: string;
  totalsByCurrency: ReadonlyArray<{
    currency: string;
    orders: number;
    ordersMissingSales: number;
    ordersMissingCost: number;
    netSales: number | null;
    costOfGoods: number | null;
    grossProfit: number | null;
  }>;
};

const cell = (value: string | number | null) => {
  const text = value === null ? "" : String(value);
  // Prevent spreadsheet formula interpretation in textual fields.
  const safe = typeof value === "string" && /^[\s]*[=+@-]/.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
};

/** Export only the already authorized report totals. Amounts are in minor units. */
export function orderProfitReportCsv(report: ProfitReport) {
  const rows: Array<Array<string | number | null>> = [
    [
      "Start date",
      "End date",
      "Time zone",
      "Currency",
      "Orders",
      "Orders missing sales",
      "Orders missing costs",
      "Net sales (minor units)",
      "Cost of goods (minor units)",
      "Gross profit (minor units)",
    ],
  ];
  for (const total of report.totalsByCurrency) {
    rows.push([
      report.startDate,
      report.endDate,
      report.timeZone,
      total.currency,
      total.orders,
      total.ordersMissingSales,
      total.ordersMissingCost,
      total.netSales,
      total.costOfGoods,
      total.grossProfit,
    ]);
  }
  return rows.map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n";
}
