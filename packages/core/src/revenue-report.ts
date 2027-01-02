import { CmsError } from "@tanstack/cms-core";
import { z } from "zod";
import { normalizeCouponCode } from "./coupon-code.ts";
import { orderRefundLedgerSchema } from "./order-refund-ops.ts";
import { defaultStoreWeekStartsOn, storeWeekStartsOnSchema } from "./store-calendar-schema.ts";

const amountSchema = z.int().nonnegative().safe();
const couponSchema = z.object({
  code: z.string().trim().min(1).max(64).optional(),
  discount: amountSchema,
});
const pricingSnapshotSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  subtotal: amountSchema,
  adjustments: z
    .object({
      discount: amountSchema.optional(),
      tax: amountSchema.optional(),
      shipping: amountSchema.optional(),
      taxBreakdown: z.object({ taxAmount: amountSchema }).optional(),
      fees: z
        .array(z.object({ amount: amountSchema, taxAmount: amountSchema }))
        .max(100)
        .optional(),
    })
    .optional(),
  coupon: couponSchema.optional(),
  coupons: z.array(couponSchema).max(100).optional(),
});
const emptyLedgerSchema = z.strictObject({});
const intervalSchema = z.enum(["day", "week", "month", "quarter", "year"]);
type RevenueReportInterval = z.infer<typeof intervalSchema>;

export type RevenueReportOrder = {
  orderId: string;
  placedAt: string;
  paidAt?: string;
  completedAt?: string;
  status: string;
  paymentStatus: string;
  currency: string;
  refundedAmount: number;
  items?: ReadonlyArray<{ quantity: number }>;
  pricingSnapshot: unknown;
  refundLedger: unknown;
  marketplaceRefundedAmount?: unknown;
};

type CurrencyTotal = {
  orders: number;
  ordersMissingSnapshot: number;
  ordersMissingRefundAllocation: number;
  ordersWithUnsupportedFees: number;
  ordersMissingItemQuantity: number;
  ordersMissingCouponIdentity: number;
  grossSales: bigint;
  returns: bigint;
  coupons: bigint;
  taxes: bigint;
  shipping: bigint;
  itemsSold: bigint;
  couponCodes: Set<string>;
};

type RevenueCurrencyTotals = {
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
};

type RevenueReportResult = {
  startDate: string;
  endDate: string;
  timeZone: string;
  dateBasis: "order_placement" | "payment_recorded" | "completion_recorded";
  refundDateBasis: "original_order_placement";
  complete: boolean;
  totalsByCurrency: Array<RevenueCurrencyTotals>;
  interval: RevenueReportInterval;
  totalsByInterval: Array<{
    intervalStart: string;
    complete: boolean;
    totalsByCurrency: Array<RevenueCurrencyTotals>;
  }>;
  dailyTotalsByDate: Array<{
    date: string;
    complete: boolean;
    totalsByCurrency: Array<RevenueCurrencyTotals>;
  }>;
};

function localDate(placedAt: string, timeZone: string) {
  const date = new Date(placedAt);
  if (!Number.isFinite(date.getTime())) {
    throw new CmsError("Revenue report order date is unavailable.", "CONFLICT");
  }
  let parts: Array<Intl.DateTimeFormatPart>;
  try {
    parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(date);
  } catch {
    throw new CmsError("Revenue report store time zone is unavailable.", "CONFLICT");
  }
  const values = new Map(parts.map(({ type, value }) => [type, value]));
  const year = values.get("year");
  const month = values.get("month");
  const day = values.get("day");
  if (!year || !month || !day) {
    throw new CmsError("Revenue report order date is unavailable.", "CONFLICT");
  }
  return `${year}-${month}-${day}`;
}

function safeAmount(value: bigint) {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new CmsError("Revenue report amount exceeds supported bounds.", "CONFLICT");
  }
  return Number(value);
}

function intervalStart(date: string, interval: RevenueReportInterval, weekStartsOn: number) {
  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime())) {
    throw new CmsError("Revenue report order date is unavailable.", "CONFLICT");
  }
  switch (interval) {
    case "day":
      return date;
    case "week": {
      if (!storeWeekStartsOnSchema.safeParse(weekStartsOn).success) {
        throw new CmsError("Revenue report store calendar is unavailable.", "CONFLICT");
      }
      const daysSinceStart = (parsed.getUTCDay() - weekStartsOn + 7) % 7;
      parsed.setUTCDate(parsed.getUTCDate() - daysSinceStart);
      return parsed.toISOString().slice(0, 10);
    }
    case "month":
      return `${date.slice(0, 7)}-01`;
    case "quarter": {
      const quarterStartMonth = Math.floor((parsed.getUTCMonth() + 1 - 1) / 3) * 3 + 1;
      return `${parsed.getUTCFullYear()}-${String(quarterStartMonth).padStart(2, "0")}-01`;
    }
    case "year":
      return `${parsed.getUTCFullYear()}-01-01`;
  }
}

function nextIntervalStart(date: string, interval: RevenueReportInterval) {
  const next = new Date(`${date}T00:00:00.000Z`);
  switch (interval) {
    case "day":
      next.setUTCDate(next.getUTCDate() + 1);
      break;
    case "week":
      next.setUTCDate(next.getUTCDate() + 7);
      break;
    case "month":
      next.setUTCMonth(next.getUTCMonth() + 1);
      break;
    case "quarter":
      next.setUTCMonth(next.getUTCMonth() + 3);
      break;
    case "year":
      next.setUTCFullYear(next.getUTCFullYear() + 1);
      break;
  }
  return next.toISOString().slice(0, 10);
}

function emptyCurrencyTotals(currency: string): RevenueCurrencyTotals {
  return {
    currency,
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
}

function reportable(order: RevenueReportOrder) {
  return (
    ["processing", "paid", "fulfilled", "partially_refunded", "refunded"].includes(order.status) &&
    ["paid", "no_payment_required", "partially_refunded", "refunded"].includes(order.paymentStatus)
  );
}

/**
 * Build a conservative revenue summary from saved order snapshots using the selected order date.
 * It leaves a currency total unavailable when a source order has incomplete money evidence.
 */
function buildRevenueReportInternal(
  input: {
    orders: ReadonlyArray<RevenueReportOrder>;
    startDate: string;
    endDate: string;
    timeZone: string;
    interval: RevenueReportInterval;
    weekStartsOn: number;
    dateType: "created" | "paid" | "completed";
  },
  includeDailyTotals: boolean,
): RevenueReportResult {
  if (input.startDate > input.endDate) {
    throw new CmsError("The revenue report date range is invalid.", "BAD_REQUEST");
  }
  const totals = new Map<string, CurrencyTotal>();
  const seenOrderIds = new Set<string>();

  for (const order of input.orders) {
    if (seenOrderIds.has(order.orderId)) {
      throw new CmsError("Revenue report discovery returned a duplicate order.", "CONFLICT");
    }
    seenOrderIds.add(order.orderId);
    if (!reportable(order)) {
      continue;
    }
    const paidAt = order.paidAt ?? order.placedAt;
    if (input.dateType === "paid" && order.paymentStatus === "no_payment_required") {
      continue;
    }
    if (input.dateType === "completed" && !order.completedAt) {
      continue;
    }
    const reportAt =
      input.dateType === "paid"
        ? paidAt
        : input.dateType === "completed"
          ? order.completedAt
          : order.placedAt;
    if (!reportAt) {
      continue;
    }
    const date = localDate(reportAt, input.timeZone);
    if (date < input.startDate || date > input.endDate) {
      throw new CmsError(
        "Revenue report discovery returned an order outside the date range.",
        "CONFLICT",
      );
    }
    if (!/^[A-Z]{3}$/.test(order.currency)) {
      throw new CmsError("Revenue report currency is unavailable.", "CONFLICT");
    }

    const total = totals.get(order.currency) ?? {
      orders: 0,
      ordersMissingSnapshot: 0,
      ordersMissingRefundAllocation: 0,
      ordersWithUnsupportedFees: 0,
      ordersMissingItemQuantity: 0,
      ordersMissingCouponIdentity: 0,
      grossSales: 0n,
      returns: 0n,
      coupons: 0n,
      taxes: 0n,
      shipping: 0n,
      itemsSold: 0n,
      couponCodes: new Set<string>(),
    };
    total.orders += 1;
    if (
      !order.items ||
      order.items.some((item) => !Number.isSafeInteger(item.quantity) || item.quantity <= 0)
    ) {
      total.ordersMissingItemQuantity += 1;
    } else {
      total.itemsSold += order.items.reduce((sum, item) => sum + BigInt(item.quantity), 0n);
    }
    const snapshot = pricingSnapshotSchema.safeParse(order.pricingSnapshot);
    if (!snapshot.success) {
      total.ordersMissingSnapshot += 1;
      totals.set(order.currency, total);
      continue;
    }
    if (snapshot.data.currency !== order.currency) {
      throw new CmsError("Revenue report currency does not match the saved order.", "CONFLICT");
    }

    const adjustments = snapshot.data.adjustments;
    const couponRows =
      snapshot.data.coupons ?? (snapshot.data.coupon ? [snapshot.data.coupon] : []);
    if (couponRows.some((coupon) => !coupon.code)) {
      total.ordersMissingCouponIdentity += 1;
    } else {
      for (const coupon of couponRows) {
        total.couponCodes.add(normalizeCouponCode(coupon.code!));
      }
    }
    const couponAmount = couponRows.reduce((sum, coupon) => sum + BigInt(coupon.discount), 0n);
    const configuredDiscount = BigInt(adjustments?.discount ?? 0);
    if (couponAmount !== configuredDiscount) {
      if (couponAmount > 0n || configuredDiscount > 0n) {
        total.ordersMissingSnapshot += 1;
        totals.set(order.currency, total);
        continue;
      }
    }

    const feeRows = adjustments?.fees ?? [];
    if (feeRows.length > 0) {
      total.ordersWithUnsupportedFees += 1;
    }
    const configuredTax = adjustments?.tax ?? 0;
    const allocatedTax = adjustments?.taxBreakdown?.taxAmount ?? 0;
    if (configuredTax !== allocatedTax) {
      total.ordersMissingSnapshot += 1;
      totals.set(order.currency, total);
      continue;
    }

    let returns = 0n;
    let refundedTax = 0n;
    let refundedShipping = 0n;
    const marketplaceRefund = order.marketplaceRefundedAmount ?? 0;
    const emptyLedger =
      order.refundLedger === undefined ||
      order.refundLedger === null ||
      emptyLedgerSchema.safeParse(order.refundLedger).success;
    const ledger = orderRefundLedgerSchema.safeParse(
      emptyLedger ? { orderId: order.orderId, entries: [] } : order.refundLedger,
    );
    if (
      !ledger.success ||
      ledger.data.orderId !== order.orderId ||
      !Number.isSafeInteger(order.refundedAmount) ||
      order.refundedAmount < 0 ||
      typeof marketplaceRefund !== "number" ||
      !Number.isSafeInteger(marketplaceRefund) ||
      marketplaceRefund < 0
    ) {
      throw new CmsError("Revenue report refund evidence is inconsistent.", "CONFLICT");
    }
    const recorded = ledger.data.entries.filter((entry) => entry.status === "recorded");
    const unresolved = ledger.data.entries.some(
      (entry) => entry.status === "provider_pending" || entry.status === "provider_unknown",
    );
    const recordedAmount = recorded.reduce((sum, entry) => sum + BigInt(entry.amount), 0n);
    if (recordedAmount + BigInt(marketplaceRefund) !== BigInt(order.refundedAmount)) {
      total.ordersMissingRefundAllocation += 1;
      totals.set(order.currency, total);
      continue;
    }
    if (unresolved || marketplaceRefund > 0 || recorded.some((entry) => !entry.components)) {
      total.ordersMissingRefundAllocation += 1;
      totals.set(order.currency, total);
      continue;
    }
    if (recorded.some((entry) => entry.currency !== order.currency)) {
      throw new CmsError("Revenue report refund currency does not match the order.", "CONFLICT");
    }
    for (const entry of recorded) {
      const components = entry.components!;
      const componentAmount =
        components.items.reduce(
          (sum, item) => sum + BigInt(item.amount) + BigInt(item.taxAmount),
          0n,
        ) +
        (components.shipping
          ? BigInt(components.shipping.amount) + BigInt(components.shipping.taxAmount)
          : 0n) +
        components.fees.reduce((sum, fee) => sum + BigInt(fee.amount) + BigInt(fee.taxAmount), 0n);
      if (componentAmount !== BigInt(entry.amount)) {
        throw new CmsError(
          "Revenue report refund components do not match the recorded amount.",
          "CONFLICT",
        );
      }
      returns += components.items.reduce((sum, item) => sum + BigInt(item.amount), 0n);
      refundedTax += components.items.reduce((sum, item) => sum + BigInt(item.taxAmount), 0n);
      if (components.shipping) {
        refundedShipping += BigInt(components.shipping.amount);
        refundedTax += BigInt(components.shipping.taxAmount);
      }
      for (const fee of components.fees) {
        refundedTax += BigInt(fee.taxAmount);
      }
    }

    total.grossSales += BigInt(snapshot.data.subtotal);
    total.returns += returns;
    total.coupons += couponAmount;
    total.taxes += BigInt(configuredTax) - refundedTax;
    total.shipping += BigInt(adjustments?.shipping ?? 0) - refundedShipping;
    totals.set(order.currency, total);
  }

  const totalsByCurrency = [...totals.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([currency, total]) => {
      const complete =
        total.ordersMissingSnapshot === 0 &&
        total.ordersMissingRefundAllocation === 0 &&
        total.ordersWithUnsupportedFees === 0;
      const grossSales = safeAmount(total.grossSales);
      const returns = safeAmount(total.returns);
      const coupons = safeAmount(total.coupons);
      const taxes = safeAmount(total.taxes);
      const shipping = safeAmount(total.shipping);
      const netSales = safeAmount(total.grossSales - total.returns - total.coupons);
      const totalSales = safeAmount(
        total.grossSales - total.returns - total.coupons + total.taxes + total.shipping,
      );
      return {
        currency,
        orders: total.orders,
        ordersMissingSnapshot: total.ordersMissingSnapshot,
        ordersMissingRefundAllocation: total.ordersMissingRefundAllocation,
        ordersWithUnsupportedFees: total.ordersWithUnsupportedFees,
        ordersMissingItemQuantity: total.ordersMissingItemQuantity,
        ordersMissingCouponIdentity: total.ordersMissingCouponIdentity,
        complete,
        itemsSold: total.ordersMissingItemQuantity === 0 ? safeAmount(total.itemsSold) : null,
        couponCount:
          total.ordersMissingSnapshot === 0 && total.ordersMissingCouponIdentity === 0
            ? total.couponCodes.size
            : null,
        grossSales: complete ? grossSales : null,
        returns: complete ? returns : null,
        coupons: complete ? coupons : null,
        netSales: complete ? netSales : null,
        taxes: complete ? taxes : null,
        shipping: complete ? shipping : null,
        totalSales: complete ? totalSales : null,
      };
    });

  const dailyOrders = new Map<string, Array<RevenueReportOrder>>();
  const intervalOrders = new Map<string, Array<RevenueReportOrder>>();
  if (includeDailyTotals) {
    for (const order of input.orders) {
      if (!reportable(order)) {
        continue;
      }
      const reportAt =
        input.dateType === "paid"
          ? (order.paidAt ?? order.placedAt)
          : input.dateType === "completed"
            ? order.completedAt
            : order.placedAt;
      if (!reportAt) {
        continue;
      }
      const date = localDate(reportAt, input.timeZone);
      if (date < input.startDate || date > input.endDate) {
        continue;
      }
      const dayOrders = dailyOrders.get(date) ?? [];
      dayOrders.push(order);
      dailyOrders.set(date, dayOrders);
      const period = intervalStart(date, input.interval, input.weekStartsOn);
      const periodOrders = intervalOrders.get(period) ?? [];
      periodOrders.push(order);
      intervalOrders.set(period, periodOrders);
    }
  }
  const dailyTotalsByDate = includeDailyTotals
    ? [...dailyOrders.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([date, dayOrders]) => {
          const report = buildRevenueReportInternal({ ...input, orders: dayOrders }, false);
          return {
            date,
            complete: report.complete,
            totalsByCurrency: report.totalsByCurrency,
          };
        })
    : [];
  const totalsByInterval = includeDailyTotals
    ? (() => {
        const firstPeriod = intervalStart(input.startDate, input.interval, input.weekStartsOn);
        const lastPeriod = intervalStart(input.endDate, input.interval, input.weekStartsOn);
        const currencies = totalsByCurrency.map(({ currency }) => currency);
        const periods: Array<RevenueReportResult["totalsByInterval"][number]> = [];
        for (
          let period = firstPeriod;
          period <= lastPeriod;
          period = nextIntervalStart(period, input.interval)
        ) {
          const report = buildRevenueReportInternal(
            { ...input, orders: intervalOrders.get(period) ?? [] },
            false,
          );
          const periodCurrencies = new Map(
            report.totalsByCurrency.map((total) => [total.currency, total]),
          );
          for (const currency of currencies) {
            if (!periodCurrencies.has(currency)) {
              periodCurrencies.set(currency, emptyCurrencyTotals(currency));
            }
          }
          const periodTotals = [...periodCurrencies.values()].sort((left, right) =>
            left.currency.localeCompare(right.currency),
          );
          periods.push({
            intervalStart: period,
            complete: periodTotals.every(({ complete }) => complete),
            totalsByCurrency: periodTotals,
          });
        }
        return periods;
      })()
    : [];

  return {
    startDate: input.startDate,
    endDate: input.endDate,
    timeZone: input.timeZone,
    dateBasis:
      input.dateType === "paid"
        ? ("payment_recorded" as const)
        : input.dateType === "completed"
          ? ("completion_recorded" as const)
          : ("order_placement" as const),
    refundDateBasis: "original_order_placement" as const,
    complete: totalsByCurrency.every(({ complete }) => complete),
    totalsByCurrency,
    interval: input.interval,
    totalsByInterval,
    dailyTotalsByDate,
  };
}

/** Build a conservative saved-snapshot revenue summary with daily store-date rows. */
export function buildRevenueReport(input: {
  orders: ReadonlyArray<RevenueReportOrder>;
  startDate: string;
  endDate: string;
  timeZone: string;
  interval?: RevenueReportInterval;
  weekStartsOn?: number;
  dateType?: "created" | "paid" | "completed";
}) {
  return buildRevenueReportInternal(
    {
      ...input,
      interval: input.interval ?? "week",
      weekStartsOn: input.weekStartsOn ?? defaultStoreWeekStartsOn,
      dateType: input.dateType ?? "paid",
    },
    true,
  );
}
