export type RevenueIndicatorField =
  | "grossSales"
  | "returns"
  | "coupons"
  | "netSales"
  | "taxes"
  | "shipping"
  | "totalSales";

export type RevenueIndicatorCurrencyTotal = {
  currency: string;
  orders: number;
  itemsSold: number | null;
  complete: boolean;
} & Record<RevenueIndicatorField, number | null>;

export type RevenueIndicatorMetric = {
  id: string;
  label: string;
  metric: RevenueIndicatorField | "itemsSold" | "orders";
  currency?: string;
  current: number | null;
  comparison: number | null;
  change:
    | { status: "not_compared" }
    | { status: "incomplete" }
    | { status: "new" }
    | { status: "calculated"; ratio: number };
};

const moneyIndicators: ReadonlyArray<{ field: RevenueIndicatorField; label: string }> = [
  { field: "grossSales", label: "Gross sales" },
  { field: "returns", label: "Returns" },
  { field: "coupons", label: "Coupons" },
  { field: "netSales", label: "Net sales" },
  { field: "taxes", label: "Taxes" },
  { field: "shipping", label: "Shipping" },
  { field: "totalSales", label: "Total sales" },
];

function change(
  current: number,
  previous: number,
  complete: boolean,
): RevenueIndicatorMetric["change"] {
  if (!complete) {
    return { status: "incomplete" } as const;
  }
  if (previous === 0) {
    return current === 0 ? { status: "calculated", ratio: 0 } : { status: "new" };
  }
  return { status: "calculated", ratio: (current - previous) / previous };
}

export function buildRevenueIndicatorMetrics(
  currentTotals: ReadonlyArray<RevenueIndicatorCurrencyTotal>,
  comparisonTotals?: ReadonlyArray<RevenueIndicatorCurrencyTotal>,
  comparisonComplete = false,
): Array<RevenueIndicatorMetric> {
  const currentByCurrency = new Map(currentTotals.map((total) => [total.currency, total]));
  const comparisonByCurrency = new Map(
    (comparisonTotals ?? []).map((total) => [total.currency, total]),
  );
  const currencies = [
    ...new Set([...currentByCurrency.keys(), ...comparisonByCurrency.keys()]),
  ].sort();
  const metrics: Array<RevenueIndicatorMetric> = [];

  for (const { field, label } of moneyIndicators) {
    for (const currency of currencies) {
      const currentTotal = currentByCurrency.get(currency);
      const comparisonTotal = comparisonByCurrency.get(currency);
      const current = currentTotal?.[field] ?? (currentTotal ? null : 0);
      const comparison = comparisonTotals
        ? (comparisonTotal?.[field] ?? (comparisonTotal ? null : 0))
        : null;
      const complete =
        (currentTotal?.complete ?? true) &&
        (comparisonTotal?.complete ?? true) &&
        current !== null &&
        comparison !== null;
      metrics.push({
        id: `${field}:${currency}`,
        label,
        metric: field,
        currency,
        current,
        comparison,
        change:
          comparison === null
            ? { status: "not_compared" }
            : change(current ?? 0, comparison, comparisonComplete && complete),
      });
    }
  }

  const addCountMetric = (field: "itemsSold" | "orders", label: string) => {
    const currentComplete =
      field === "orders" || currentTotals.every((total) => total[field] !== null);
    const comparisonValue = comparisonTotals
      ? comparisonTotals.every((total) => total[field] !== null)
        ? comparisonTotals.reduce((sum, total) => sum + (total[field] ?? 0), 0)
        : null
      : null;
    const currentValue = currentComplete
      ? currentTotals.reduce((sum, total) => sum + (total[field] ?? 0), 0)
      : null;
    metrics.push({
      id: field,
      label,
      metric: field,
      current: currentValue,
      comparison: comparisonValue,
      change:
        comparisonValue === null
          ? { status: "not_compared" }
          : change(currentValue ?? 0, comparisonValue, comparisonComplete && currentComplete),
    });
  };

  addCountMetric("itemsSold", "Items sold");
  addCountMetric("orders", "Orders");
  return metrics;
}
