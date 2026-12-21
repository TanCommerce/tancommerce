type DailyTotal = {
  date: string;
  currency: string;
  itemsSold: number;
  netSales: number;
  orders: number;
};

export type CategorySalesChartMetric = "itemsSold" | "netSales" | "orders";

export type CategorySalesChartSeries = {
  id: string;
  label: string;
  period: "current" | "comparison";
  currency?: string;
  values: ReadonlyArray<number>;
};

function listDates(startDate: string, endDate: string) {
  const first = Date.parse(`${startDate}T00:00:00.000Z`);
  const last = Date.parse(`${endDate}T00:00:00.000Z`);
  if (!Number.isFinite(first) || !Number.isFinite(last) || first > last) {
    return [];
  }
  const dates: Array<string> = [];
  for (let day = first; day <= last; day += 24 * 60 * 60 * 1000) {
    dates.push(new Date(day).toISOString().slice(0, 10));
  }
  return dates;
}

function valuesByDate(
  rows: ReadonlyArray<DailyTotal>,
  dates: ReadonlyArray<string>,
  metric: Exclude<CategorySalesChartMetric, "netSales">,
) {
  const totals = new Map<string, bigint>();
  for (const row of rows) {
    const total = (totals.get(row.date) ?? 0n) + BigInt(row[metric]);
    if (total > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new RangeError("Category report chart totals exceed supported bounds.");
    }
    totals.set(row.date, total);
  }
  return dates.map((date) => Number(totals.get(date) ?? 0n));
}

function netSalesValuesByDate(
  rows: ReadonlyArray<DailyTotal>,
  dates: ReadonlyArray<string>,
  currency: string,
) {
  const totals = new Map<string, bigint>();
  for (const row of rows) {
    if (row.currency !== currency) {
      continue;
    }
    const total = (totals.get(row.date) ?? 0n) + BigInt(row.netSales);
    if (total > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new RangeError("Category report chart totals exceed supported bounds.");
    }
    totals.set(row.date, total);
  }
  return dates.map((date) => Number(totals.get(date) ?? 0n));
}

export function buildCategorySalesChartSeries(input: {
  current: { startDate: string; endDate: string; dailyTotalsByCurrency: ReadonlyArray<DailyTotal> };
  comparison?: {
    startDate: string;
    endDate: string;
    dailyTotalsByCurrency: ReadonlyArray<DailyTotal>;
  };
  metric: CategorySalesChartMetric;
  currency?: string;
}) {
  const currentDates = listDates(input.current.startDate, input.current.endDate);
  const comparisonDates = input.comparison
    ? listDates(input.comparison.startDate, input.comparison.endDate)
    : [];
  if (currentDates.length === 0) {
    return { dates: currentDates, series: [] as Array<CategorySalesChartSeries> };
  }

  if (input.metric !== "netSales") {
    const currentValues = valuesByDate(
      input.current.dailyTotalsByCurrency,
      currentDates,
      input.metric,
    );
    const series: Array<CategorySalesChartSeries> = [
      { id: "current", label: "Current period", period: "current", values: currentValues },
    ];
    if (input.comparison) {
      const comparisonValues = valuesByDate(
        input.comparison.dailyTotalsByCurrency,
        comparisonDates,
        input.metric,
      );
      series.push({
        id: "comparison",
        label: "Comparison period",
        period: "comparison",
        values: currentDates.map((_, index) => comparisonValues[index] ?? 0),
      });
    }
    return { dates: currentDates, series };
  }

  const currencies = [
    ...new Set([
      ...input.current.dailyTotalsByCurrency.map((row) => row.currency),
      ...(input.comparison?.dailyTotalsByCurrency.map((row) => row.currency) ?? []),
    ]),
  ].sort();
  const selectedCurrencies = input.currency
    ? currencies.filter((value) => value === input.currency)
    : currencies;
  const series: Array<CategorySalesChartSeries> = [];
  for (const currency of selectedCurrencies) {
    series.push({
      id: `current:${currency}`,
      label: `Current period (${currency})`,
      period: "current",
      currency,
      values: netSalesValuesByDate(input.current.dailyTotalsByCurrency, currentDates, currency),
    });
    if (input.comparison) {
      const comparisonValues = netSalesValuesByDate(
        input.comparison.dailyTotalsByCurrency,
        comparisonDates,
        currency,
      );
      series.push({
        id: `comparison:${currency}`,
        label: `Comparison period (${currency})`,
        period: "comparison",
        currency,
        values: currentDates.map((_, index) => comparisonValues[index] ?? 0),
      });
    }
  }
  return { dates: currentDates, series };
}
