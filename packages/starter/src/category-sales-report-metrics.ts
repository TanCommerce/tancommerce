type CurrencyTotal = {
  currency: string;
  itemsSold: number;
  netSales: number;
  orders: number;
};

type CategorySalesMetricChange =
  | { status: "not_compared" }
  | { status: "incomplete" }
  | { status: "new" }
  | { status: "calculated"; ratio: number };

export type CategorySalesSummaryMetric = {
  id: string;
  label: string;
  currency?: string;
  current: number;
  comparison: number | null;
  change: CategorySalesMetricChange;
};

function sum(totals: ReadonlyArray<CurrencyTotal>, field: "itemsSold" | "orders") {
  return totals.reduce((result, total) => result + total[field], 0);
}

function getChange(
  current: number,
  comparison: number,
  comparable: boolean,
): CategorySalesMetricChange {
  if (!comparable) {
    return { status: "incomplete" } as const;
  }
  if (comparison === 0) {
    return current === 0 ? { status: "calculated", ratio: 0 } : { status: "new" };
  }
  return { status: "calculated", ratio: (current - comparison) / comparison };
}

export function buildCategorySalesSummaryMetrics(
  currentTotals: ReadonlyArray<CurrencyTotal>,
  comparisonTotals?: ReadonlyArray<CurrencyTotal>,
  comparisonComplete = false,
): Array<CategorySalesSummaryMetric> {
  const metrics: Array<CategorySalesSummaryMetric> = [];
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
