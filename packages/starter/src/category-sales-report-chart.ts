type DailyTotal = {
  date: string;
  currency: string;
  itemsSold: number;
  netSales: number;
  orders: number;
  grossSales?: number;
  returns?: number;
  coupons?: number;
  taxes?: number;
  shipping?: number;
  totalSales?: number;
};

export type CategorySalesChartMetric = "itemsSold" | "netSales" | "orders";
export type CategorySalesChartInterval = "hour" | "day" | "week" | "month" | "quarter" | "year";
export type SalesReportChartMetric =
  | CategorySalesChartMetric
  | "grossSales"
  | "returns"
  | "coupons"
  | "taxes"
  | "shipping"
  | "totalSales";
export type SalesReportChartInterval = CategorySalesChartInterval;

export function isSalesReportChartCurrencyMetric(metric: SalesReportChartMetric) {
  return metric !== "itemsSold" && metric !== "orders";
}

type HourlySlot = {
  hour: string;
  utcOffset?: string;
  totalsByCurrency: ReadonlyArray<{
    currency: string;
    itemsSold: number;
    netSales: number;
    orders: number;
    grossSales?: number;
    returns?: number;
    coupons?: number;
    taxes?: number;
    shipping?: number;
    totalSales?: number;
  }>;
};

type ProductDailyTotal = DailyTotal & { productId: string };
type VariantDailyTotal = DailyTotal & { variantId: string };

type ProductHourlySlot = {
  hour: string;
  utcOffset: string;
  totalsByProductCurrency: ReadonlyArray<{ productId: string } & Omit<DailyTotal, "date">>;
};

type VariantHourlySlot = {
  hour: string;
  utcOffset: string;
  totalsByVariantCurrency: ReadonlyArray<{ variantId: string } & Omit<DailyTotal, "date">>;
};

export type SalesReportChartData = {
  startDate: string;
  endDate: string;
  timeZone: string;
  weekStartsOn?: number;
  dailyTotalsByCurrency?: ReadonlyArray<DailyTotal>;
  hourlyTotalsBySlot?: ReadonlyArray<HourlySlot>;
  dailyTotalsByProduct?: ReadonlyArray<ProductDailyTotal>;
  hourlyTotalsByProductSlot?: ReadonlyArray<ProductHourlySlot>;
  dailyTotalsByVariant?: ReadonlyArray<VariantDailyTotal>;
  hourlyTotalsByVariantSlot?: ReadonlyArray<VariantHourlySlot>;
};

export type CategorySalesChartSeries = {
  id: string;
  label: string;
  period: "current" | "comparison";
  currency?: string;
  values: ReadonlyArray<number>;
};

export type SalesReportProduct = { id: string; title: string };
export type SalesReportVariant = { id: string; label: string };

export type SalesReportProductChartSegment = {
  productId: string;
  productTitle: string;
  dates: ReadonlyArray<string>;
  labels: ReadonlyArray<string>;
  series: ReadonlyArray<CategorySalesChartSeries>;
};

const dayMilliseconds = 24 * 60 * 60 * 1000;

function parseDate(date: string) {
  const timestamp = Date.parse(`${date}T00:00:00.000Z`);
  return Number.isFinite(timestamp) ? new Date(timestamp) : null;
}

function formatDate(date: Date) {
  return date.toISOString().slice(0, 10);
}

function validatedWeekStartsOn(value: number) {
  if (!Number.isInteger(value) || value < 0 || value > 6) {
    throw new RangeError(
      "The store week start must be a day from Sunday (0) through Saturday (6).",
    );
  }
  return value;
}

function dateCount(startDate: string, endDate: string) {
  const first = parseDate(startDate)?.getTime();
  const last = parseDate(endDate)?.getTime();
  if (first === undefined || last === undefined || first > last) {
    return 0;
  }
  return Math.floor((last - first) / dayMilliseconds) + 1;
}

export function getCategorySalesChartIntervals(startDate: string, endDate: string) {
  const days = dateCount(startDate, endDate);
  if (days === 0) {
    return [] as Array<CategorySalesChartInterval>;
  }
  if (days === 1) {
    return ["day", "hour"] as Array<CategorySalesChartInterval>;
  }
  if (days < 7) {
    return ["day"] as Array<CategorySalesChartInterval>;
  }
  if (days < 28) {
    return ["day", "week"] as Array<CategorySalesChartInterval>;
  }
  if (days <= 89) {
    return ["day", "week", "month"] as Array<CategorySalesChartInterval>;
  }
  if (days < 366) {
    return ["day", "week", "month", "quarter"] as Array<CategorySalesChartInterval>;
  }
  return ["day", "week", "month", "quarter", "year"] as Array<CategorySalesChartInterval>;
}

function intervalStart(date: string, interval: CategorySalesChartInterval, weekStartsOn = 1) {
  const parsed = parseDate(date);
  if (!parsed) {
    return null;
  }
  switch (interval) {
    case "hour":
      return null;
    case "day":
      return parsed;
    case "week": {
      const firstDay = validatedWeekStartsOn(weekStartsOn);
      const daysSinceWeekStart = (parsed.getUTCDay() - firstDay + 7) % 7;
      return new Date(parsed.getTime() - daysSinceWeekStart * dayMilliseconds);
    }
    case "month":
      return new Date(Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), 1));
    case "quarter":
      return new Date(
        Date.UTC(parsed.getUTCFullYear(), Math.floor(parsed.getUTCMonth() / 3) * 3, 1),
      );
    case "year":
      return new Date(Date.UTC(parsed.getUTCFullYear(), 0, 1));
  }
}

function nextInterval(start: Date, interval: CategorySalesChartInterval) {
  switch (interval) {
    case "hour":
      return new Date(start.getTime() + 60 * 60 * 1000);
    case "day":
      return new Date(start.getTime() + dayMilliseconds);
    case "week":
      return new Date(start.getTime() + 7 * dayMilliseconds);
    case "month":
      return new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
    case "quarter":
      return new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 3, 1));
    case "year":
      return new Date(Date.UTC(start.getUTCFullYear() + 1, 0, 1));
  }
}

function intervalLabel(start: Date, interval: CategorySalesChartInterval) {
  const year = start.getUTCFullYear();
  switch (interval) {
    case "hour":
      return `${formatDate(start)} ${String(start.getUTCHours()).padStart(2, "0")}:00`;
    case "day":
    case "week":
      return formatDate(start);
    case "month":
      return `${year}-${String(start.getUTCMonth() + 1).padStart(2, "0")}`;
    case "quarter":
      return `${year} Q${Math.floor(start.getUTCMonth() / 3) + 1}`;
    case "year":
      return String(year);
  }
}

function listIntervals(
  startDate: string,
  endDate: string,
  interval: CategorySalesChartInterval,
  weekStartsOn = 1,
) {
  if (interval === "hour") {
    return [];
  }
  const first = parseDate(startDate);
  const last = parseDate(endDate);
  if (!first || !last || first > last) {
    return [];
  }
  const result: Array<{ key: string; label: string }> = [];
  let cursor = intervalStart(startDate, interval, weekStartsOn);
  while (cursor && cursor <= last) {
    result.push({ key: formatDate(cursor), label: intervalLabel(cursor, interval) });
    cursor = nextInterval(cursor, interval);
  }
  return result;
}

export function getCategorySalesChartBucketCount(
  startDate: string,
  endDate: string,
  interval: CategorySalesChartInterval,
  weekStartsOn = 1,
) {
  if (interval === "hour") {
    return dateCount(startDate, endDate) === 1 ? 25 : 0;
  }
  const first = intervalStart(startDate, interval, weekStartsOn);
  const last = intervalStart(endDate, interval, weekStartsOn);
  if (!first || !last || first > last) {
    return 0;
  }
  switch (interval) {
    case "day":
      return dateCount(startDate, endDate);
    case "week":
      return Math.floor((last.getTime() - first.getTime()) / (7 * dayMilliseconds)) + 1;
    case "month":
      return (
        (last.getUTCFullYear() - first.getUTCFullYear()) * 12 +
        last.getUTCMonth() -
        first.getUTCMonth() +
        1
      );
    case "quarter":
      return (
        Math.floor(
          ((last.getUTCFullYear() - first.getUTCFullYear()) * 12 +
            last.getUTCMonth() -
            first.getUTCMonth()) /
            3,
        ) + 1
      );
    case "year":
      return last.getUTCFullYear() - first.getUTCFullYear() + 1;
  }
}

function sumByInterval(
  rows: ReadonlyArray<DailyTotal>,
  dates: ReadonlyArray<string>,
  interval: CategorySalesChartInterval,
  metric: SalesReportChartMetric,
  startDate: string,
  endDate: string,
  weekStartsOn = 1,
  currency?: string,
) {
  const totals = new Map<string, bigint>();
  for (const row of rows) {
    if (
      row.date < startDate ||
      row.date > endDate ||
      (currency !== undefined && row.currency !== currency)
    ) {
      continue;
    }
    const key = intervalStart(row.date, interval, weekStartsOn);
    if (!key) {
      continue;
    }
    const bucket = formatDate(key);
    const total = (totals.get(bucket) ?? 0n) + BigInt(row[metric] ?? 0);
    if (total > BigInt(Number.MAX_SAFE_INTEGER) || total < BigInt(Number.MIN_SAFE_INTEGER)) {
      throw new RangeError("Category report chart totals exceed supported bounds.");
    }
    totals.set(bucket, total);
  }
  return dates.map((date) => Number(totals.get(date) ?? 0n));
}

function sumHourly(
  slots: ReadonlyArray<HourlySlot>,
  metric: SalesReportChartMetric,
  currency?: string,
) {
  return slots.map((slot) => {
    const total = slot.totalsByCurrency.reduce((sum, row) => {
      if (currency !== undefined && row.currency !== currency) {
        return sum;
      }
      return sum + BigInt(row[metric] ?? 0);
    }, 0n);
    if (total > BigInt(Number.MAX_SAFE_INTEGER) || total < BigInt(Number.MIN_SAFE_INTEGER)) {
      throw new RangeError("Category report chart totals exceed supported bounds.");
    }
    return Number(total);
  });
}

function alignHourlyComparison(
  currentSlots: ReadonlyArray<HourlySlot>,
  comparisonSlots: ReadonlyArray<HourlySlot>,
  comparisonValues: ReadonlyArray<number>,
) {
  const occurrenceByHour = new Map<string, number>();
  const valueByHourOccurrence = new Map<string, number>();
  comparisonSlots.forEach((slot, index) => {
    const occurrence = occurrenceByHour.get(slot.hour) ?? 0;
    occurrenceByHour.set(slot.hour, occurrence + 1);
    valueByHourOccurrence.set(`${slot.hour}|${occurrence}`, comparisonValues[index] ?? 0);
  });
  occurrenceByHour.clear();
  return currentSlots.map((slot) => {
    const occurrence = occurrenceByHour.get(slot.hour) ?? 0;
    occurrenceByHour.set(slot.hour, occurrence + 1);
    return valueByHourOccurrence.get(`${slot.hour}|${occurrence}`) ?? 0;
  });
}

function buildHourlyChartSeries(input: {
  current: {
    startDate: string;
    endDate: string;
    hourlyTotalsBySlot?: ReadonlyArray<HourlySlot>;
  };
  comparison?: {
    startDate: string;
    endDate: string;
    hourlyTotalsBySlot?: ReadonlyArray<HourlySlot>;
  };
  metric: SalesReportChartMetric;
  currency?: string;
}) {
  if (dateCount(input.current.startDate, input.current.endDate) !== 1) {
    return {
      dates: [] as Array<string>,
      labels: [] as Array<string>,
      series: [] as Array<CategorySalesChartSeries>,
    };
  }
  const currentSlots = input.current.hourlyTotalsBySlot ?? [];
  const comparisonSlots = input.comparison?.hourlyTotalsBySlot ?? [];
  const dates = currentSlots.map((slot) =>
    slot.utcOffset ? `${slot.hour}|${slot.utcOffset}` : slot.hour,
  );
  const labels = currentSlots.map((slot) =>
    slot.utcOffset ? `${slot.hour} UTC${slot.utcOffset}` : slot.hour,
  );
  if (!isSalesReportChartCurrencyMetric(input.metric)) {
    const series: Array<CategorySalesChartSeries> = [
      {
        id: "current",
        label: "Current period",
        period: "current",
        values: sumHourly(currentSlots, input.metric),
      },
    ];
    if (input.comparison) {
      const comparisonValues = sumHourly(comparisonSlots, input.metric);
      series.push({
        id: "comparison",
        label: "Comparison period",
        period: "comparison",
        values: alignHourlyComparison(currentSlots, comparisonSlots, comparisonValues),
      });
    }
    return { dates, labels, series };
  }

  const currencies = [
    ...new Set([
      ...currentSlots.flatMap((slot) => slot.totalsByCurrency.map((row) => row.currency)),
      ...comparisonSlots.flatMap((slot) => slot.totalsByCurrency.map((row) => row.currency)),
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
      values: sumHourly(currentSlots, input.metric, currency),
    });
    if (input.comparison) {
      const comparisonValues = sumHourly(comparisonSlots, input.metric, currency);
      series.push({
        id: `comparison:${currency}`,
        label: `Comparison period (${currency})`,
        period: "comparison",
        currency,
        values: alignHourlyComparison(currentSlots, comparisonSlots, comparisonValues),
      });
    }
  }
  return { dates, labels, series };
}

export function buildCategorySalesChartSeries(input: {
  current: {
    startDate: string;
    endDate: string;
    weekStartsOn?: number;
    dailyTotalsByCurrency: ReadonlyArray<DailyTotal>;
    hourlyTotalsBySlot?: ReadonlyArray<HourlySlot>;
  };
  comparison?: {
    startDate: string;
    endDate: string;
    weekStartsOn?: number;
    dailyTotalsByCurrency: ReadonlyArray<DailyTotal>;
    hourlyTotalsBySlot?: ReadonlyArray<HourlySlot>;
  };
  metric: SalesReportChartMetric;
  interval?: CategorySalesChartInterval;
  currency?: string;
}) {
  const interval = input.interval ?? "day";
  if (interval === "hour") {
    return buildHourlyChartSeries(input);
  }
  const currentWeekStartsOn = input.current.weekStartsOn ?? 1;
  const comparisonWeekStartsOn = input.comparison?.weekStartsOn ?? currentWeekStartsOn;
  const currentIntervals = listIntervals(
    input.current.startDate,
    input.current.endDate,
    interval,
    currentWeekStartsOn,
  );
  const comparisonIntervals = input.comparison
    ? listIntervals(
        input.comparison.startDate,
        input.comparison.endDate,
        interval,
        comparisonWeekStartsOn,
      )
    : [];
  if (currentIntervals.length === 0) {
    return {
      dates: [] as Array<string>,
      labels: [] as Array<string>,
      series: [] as Array<CategorySalesChartSeries>,
    };
  }
  const dates = currentIntervals.map(({ key }) => key);
  const labels = currentIntervals.map(({ label }) => label);

  if (!isSalesReportChartCurrencyMetric(input.metric)) {
    const currentValues = sumByInterval(
      input.current.dailyTotalsByCurrency,
      dates,
      interval,
      input.metric,
      input.current.startDate,
      input.current.endDate,
      currentWeekStartsOn,
    );
    const series: Array<CategorySalesChartSeries> = [
      { id: "current", label: "Current period", period: "current", values: currentValues },
    ];
    if (input.comparison) {
      const comparisonValues = sumByInterval(
        input.comparison.dailyTotalsByCurrency,
        comparisonIntervals.map(({ key }) => key),
        interval,
        input.metric,
        input.comparison.startDate,
        input.comparison.endDate,
        comparisonWeekStartsOn,
      );
      series.push({
        id: "comparison",
        label: "Comparison period",
        period: "comparison",
        values: currentIntervals.map((_, index) => comparisonValues[index] ?? 0),
      });
    }
    return { dates, labels, series };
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
      values: sumByInterval(
        input.current.dailyTotalsByCurrency,
        dates,
        interval,
        input.metric,
        input.current.startDate,
        input.current.endDate,
        currentWeekStartsOn,
        currency,
      ),
    });
    if (input.comparison) {
      const comparisonValues = sumByInterval(
        input.comparison.dailyTotalsByCurrency,
        comparisonIntervals.map(({ key }) => key),
        interval,
        input.metric,
        input.comparison.startDate,
        input.comparison.endDate,
        comparisonWeekStartsOn,
        currency,
      );
      series.push({
        id: `comparison:${currency}`,
        label: `Comparison period (${currency})`,
        period: "comparison",
        currency,
        values: currentIntervals.map((_, index) => comparisonValues[index] ?? 0),
      });
    }
  }
  return { dates, labels, series };
}

export const getSalesReportChartIntervals = getCategorySalesChartIntervals;
export const getSalesReportChartBucketCount = getCategorySalesChartBucketCount;
export const buildSalesReportChartSeries = buildCategorySalesChartSeries;

function productDailyTotals(
  report: SalesReportChartData,
  productId: string,
  currency?: string,
): Array<DailyTotal> {
  const totals = (report.dailyTotalsByProduct ?? [])
    .filter((row) => row.productId === productId)
    .map(({ productId: _productId, ...row }) => row);
  if (!currency || totals.some((row) => row.currency === currency)) {
    return totals;
  }
  return [
    ...totals,
    {
      date: report.startDate,
      currency,
      itemsSold: 0,
      netSales: 0,
      orders: 0,
    },
  ];
}

function productHourlyTotals(report: SalesReportChartData, productId: string, currency?: string) {
  const slots = (report.hourlyTotalsByProductSlot ?? []).map((slot) => ({
    hour: slot.hour,
    utcOffset: slot.utcOffset,
    totalsByCurrency: slot.totalsByProductCurrency
      .filter((row) => row.productId === productId)
      .map(({ productId: _productId, ...row }) => row),
  }));
  if (
    !currency ||
    slots.some((slot) => slot.totalsByCurrency.some((row) => row.currency === currency)) ||
    slots.length === 0
  ) {
    return slots;
  }
  const first = slots[0];
  if (!first) {
    return slots;
  }
  return [
    {
      ...first,
      totalsByCurrency: [
        ...first.totalsByCurrency,
        { currency, itemsSold: 0, netSales: 0, orders: 0 },
      ],
    },
    ...slots.slice(1),
  ];
}

/** Build a separate chart series set for each selected product, matching WooCommerce comparison mode. */
export function buildSelectedProductComparisonChartSegments(input: {
  current: SalesReportChartData;
  comparison?: SalesReportChartData;
  products: ReadonlyArray<SalesReportProduct>;
  metric: CategorySalesChartMetric;
  interval?: CategorySalesChartInterval;
  currency?: string;
}): Array<SalesReportProductChartSegment> {
  const interval = input.interval ?? "day";
  return input.products.map((product) => {
    const current = {
      ...input.current,
      dailyTotalsByCurrency: productDailyTotals(
        input.current,
        product.id,
        isSalesReportChartCurrencyMetric(input.metric) ? input.currency : undefined,
      ),
      hourlyTotalsBySlot: productHourlyTotals(
        input.current,
        product.id,
        isSalesReportChartCurrencyMetric(input.metric) && interval === "hour"
          ? input.currency
          : undefined,
      ),
    };
    const comparison = input.comparison
      ? {
          ...input.comparison,
          dailyTotalsByCurrency: productDailyTotals(
            input.comparison,
            product.id,
            isSalesReportChartCurrencyMetric(input.metric) ? input.currency : undefined,
          ),
          hourlyTotalsBySlot: productHourlyTotals(
            input.comparison,
            product.id,
            isSalesReportChartCurrencyMetric(input.metric) && interval === "hour"
              ? input.currency
              : undefined,
          ),
        }
      : undefined;
    const chart = buildCategorySalesChartSeries({
      current,
      ...(comparison ? { comparison } : null),
      metric: input.metric,
      interval,
      ...(isSalesReportChartCurrencyMetric(input.metric) && input.currency
        ? { currency: input.currency }
        : null),
    });
    return {
      productId: product.id,
      productTitle: product.title,
      dates: chart.dates,
      labels: chart.labels,
      series: chart.series.map((series) => ({
        ...series,
        id: `${product.id}:${series.id}`,
        label: `${product.title} · ${series.label}`,
      })),
    };
  });
}

export function buildSelectedVariantComparisonChartSegments(input: {
  current: SalesReportChartData;
  comparison?: SalesReportChartData;
  variants: ReadonlyArray<SalesReportVariant>;
  metric: CategorySalesChartMetric;
  interval?: CategorySalesChartInterval;
  currency?: string;
}): Array<SalesReportProductChartSegment> {
  const asProductChartData = (report: SalesReportChartData): SalesReportChartData => ({
    ...report,
    dailyTotalsByProduct: (report.dailyTotalsByVariant ?? []).map(({ variantId, ...total }) => ({
      ...total,
      productId: variantId,
    })),
    hourlyTotalsByProductSlot: (report.hourlyTotalsByVariantSlot ?? []).map(
      ({ hour, utcOffset, totalsByVariantCurrency }) => ({
        hour,
        utcOffset,
        totalsByProductCurrency: totalsByVariantCurrency.map(({ variantId, ...total }) => ({
          ...total,
          productId: variantId,
        })),
      }),
    ),
  });

  return buildSelectedProductComparisonChartSegments({
    current: asProductChartData(input.current),
    ...(input.comparison ? { comparison: asProductChartData(input.comparison) } : null),
    products: input.variants.map(({ id, label }) => ({ id, title: label })),
    metric: input.metric,
    ...(input.interval ? { interval: input.interval } : null),
    ...(input.currency ? { currency: input.currency } : null),
  });
}
