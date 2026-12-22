type CurrencyTotal = {
  currency: string;
  itemsSold: number;
  netSales: number;
  orders: number;
};

export type SalesReportMetricChange =
  | { status: "not_compared" }
  | { status: "incomplete" }
  | { status: "new" }
  | { status: "calculated"; ratio: number };

export type SalesReportSummaryMetric = {
  id: string;
  label: string;
  currency?: string;
  current: number;
  comparison: number | null;
  change: SalesReportMetricChange;
};

function sum(totals: ReadonlyArray<CurrencyTotal>, field: "itemsSold" | "orders") {
  return totals.reduce((result, total) => result + total[field], 0);
}

function getChange(
  current: number,
  comparison: number,
  comparable: boolean,
): SalesReportMetricChange {
  if (!comparable) {
    return { status: "incomplete" } as const;
  }
  if (comparison === 0) {
    return current === 0 ? { status: "calculated", ratio: 0 } : { status: "new" };
  }
  return { status: "calculated", ratio: (current - comparison) / comparison };
}

export function buildSalesReportSummaryMetrics(
  currentTotals: ReadonlyArray<CurrencyTotal>,
  comparisonTotals?: ReadonlyArray<CurrencyTotal>,
  comparisonComplete = false,
): Array<SalesReportSummaryMetric> {
  const metrics: Array<SalesReportSummaryMetric> = [];
  const addCountMetric = (id: "itemsSold" | "orders", label: string) => {
    const current = sum(currentTotals, id);
    const comparison = comparisonTotals ? sum(comparisonTotals, id) : null;
    metrics.push({
      id,
      label,
      current,
      comparison,
      change:
        comparison === null
          ? { status: "not_compared" }
          : getChange(current, comparison, comparisonComplete),
    });
  };

  addCountMetric("itemsSold", "Items sold");

  const currentByCurrency = new Map(currentTotals.map((total) => [total.currency, total]));
  const comparisonByCurrency = new Map(
    (comparisonTotals ?? []).map((total) => [total.currency, total]),
  );
  const currencies = [
    ...new Set([...currentByCurrency.keys(), ...comparisonByCurrency.keys()]),
  ].sort();
  for (const currency of currencies) {
    const current = currentByCurrency.get(currency)?.netSales ?? 0;
    const comparison = comparisonTotals
      ? (comparisonByCurrency.get(currency)?.netSales ?? 0)
      : null;
    metrics.push({
      id: `netSales:${currency}`,
      label: "Net sales",
      currency,
      current,
      comparison,
      change:
        comparison === null
          ? { status: "not_compared" }
          : getChange(current, comparison, comparisonComplete),
    });
  }

  addCountMetric("orders", "Orders");
  return metrics;
}

export type CategorySalesSummaryMetric = SalesReportSummaryMetric;
export const buildCategorySalesSummaryMetrics = buildSalesReportSummaryMetrics;
