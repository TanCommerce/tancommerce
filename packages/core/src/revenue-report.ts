import { CmsError } from "@tanstack/cms-core";
import { z } from "zod";
import { normalizeCouponCode } from "./coupon-code.ts";
import { orderRefundLedgerSchema } from "./order-refund-ops.ts";
import { defaultStoreWeekStartsOn, storeWeekStartsOnSchema } from "./store-calendar-schema.ts";

const amountSchema = z.int().nonnegative().safe();
const couponSchema = z.object({
  couponId: z.string().trim().min(1).max(256).optional(),
  code: z.string().trim().min(1).max(64).optional(),
  discount: amountSchema,
  lineDiscounts: z
    .array(z.strictObject({ variantId: z.string().trim().min(1).max(256), amount: amountSchema }))
    .max(500)
    .optional(),
});
const revenueTaxLineSchema = z.object({
  variantId: z.string().trim().min(1).max(256),
  amount: amountSchema,
  netAmount: amountSchema,
  baseTaxAmount: amountSchema.optional(),
  taxes: z
    .array(
      z.object({
        rateId: z.union([z.string().trim().min(1), z.int().positive().safe()]),
        amount: amountSchema,
      }),
    )
    .max(100),
  taxAmount: amountSchema,
  grossAmount: amountSchema,
});
function couponSegmentKey(coupon: z.infer<typeof couponSchema>) {
  if (coupon.couponId) {
    return `id:${coupon.couponId}`;
  }
  return coupon.code ? `code:${normalizeCouponCode(coupon.code)}` : null;
}

function couponSegmentIdentity(key: string) {
  return key.startsWith("id:") ? key.slice(3) : key.slice(5);
}
function roundQuantityShare(amount: number, quantity: bigint, denominator: bigint): number {
  const numerator = BigInt(amount) * quantity;
  const rounded = (numerator * 2n + denominator) / (denominator * 2n);
  if (rounded > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new CmsError("Revenue report amount exceeds supported bounds.", "CONFLICT");
  }
  return Number(rounded);
}
function inReportRange(
  order: RevenueReportOrder,
  input: {
    startDate: string;
    endDate: string;
    timeZone: string;
    dateType: "created" | "paid" | "completed";
  },
) {
  if (
    !reportable(order) ||
    (input.dateType === "paid" && order.paymentStatus === "no_payment_required")
  ) {
    return false;
  }
  const reportAt =
    input.dateType === "paid"
      ? (order.paidAt ?? order.placedAt)
      : input.dateType === "completed"
        ? order.completedAt
        : order.placedAt;
  if (!reportAt) {
    return false;
  }
  const date = localDate(reportAt, input.timeZone);
  return date >= input.startDate && date <= input.endDate;
}
const pricingSnapshotSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  subtotal: amountSchema,
  adjustments: z
    .object({
      discount: amountSchema.optional(),
      tax: amountSchema.optional(),
      shipping: amountSchema.optional(),
      taxBreakdown: z
        .object({
          priceBasis: z.enum(["exclusive", "inclusive"]).optional(),
          taxAmount: amountSchema,
          lines: z.array(revenueTaxLineSchema).max(500).optional(),
          shipping: z.object({ amount: amountSchema, taxAmount: amountSchema }).optional(),
        })
        .optional(),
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
  items?: ReadonlyArray<{
    quantity: number;
    variantId?: string;
    productId?: string;
    unitAmount?: number;
  }>;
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
  appliedCouponDiscounts: bigint;
  returns: bigint;
  netReturns: bigint;
  coupons: bigint;
  taxes: bigint;
  shipping: bigint;
  itemsSold: bigint;
  couponIdentities: Set<string>;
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

type RevenueReportSegment = {
  segmentId: string;
  segmentLabel: string;
  totalsByCurrency: Array<RevenueCurrencyTotals>;
};

type RevenueReportResult = {
  startDate: string;
  endDate: string;
  timeZone: string;
  dateBasis: "order_placement" | "payment_recorded" | "completion_recorded";
  refundDateBasis: "refund_event_date";
  complete: boolean;
  totalsByCurrency: Array<RevenueCurrencyTotals>;
  interval: RevenueReportInterval;
  totalsByInterval: Array<{
    intervalStart: string;
    complete: boolean;
    totalsByCurrency: Array<RevenueCurrencyTotals>;
    segments?: Array<RevenueReportSegment>;
  }>;
  dailyTotalsByDate: Array<{
    date: string;
    complete: boolean;
    totalsByCurrency: Array<RevenueCurrencyTotals>;
  }>;
  hourlyTotalsBySlot: Array<{
    hour: string;
    utcOffset: string;
    totalsByCurrency: Array<RevenueCurrencyTotals>;
  }>;
  hourlyTotalsByHour: Array<{
    hour: string;
    totalsByCurrency: Array<RevenueCurrencyTotals>;
  }>;
  segments?: Array<RevenueReportSegment>;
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

function safeSignedAmount(value: bigint) {
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) {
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

function refundEventTimestamp(entry: z.infer<typeof orderRefundLedgerSchema>["entries"][number]) {
  return entry.refundedAt ?? (entry.method === "stripe" ? null : entry.createdAt);
}

function refundEventDate(timestamp: number, timeZone: string) {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) {
    throw new CmsError("Revenue report refund date is unavailable.", "CONFLICT");
  }
  return localDate(date.toISOString(), timeZone);
}

function localHour(timestamp: number, timeZone: string) {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) {
    throw new CmsError("Revenue report event time is unavailable.", "CONFLICT");
  }
  let parts: Array<Intl.DateTimeFormatPart>;
  try {
    parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZoneName: "longOffset",
    }).formatToParts(date);
  } catch {
    throw new CmsError("Revenue report store time zone is unavailable.", "CONFLICT");
  }
  const values = new Map(parts.map(({ type, value }) => [type, value]));
  const year = values.get("year");
  const month = values.get("month");
  const day = values.get("day");
  const hour = values.get("hour");
  const minute = values.get("minute");
  const zone = values.get("timeZoneName");
  if (!year || !month || !day || !hour || !minute || !zone) {
    throw new CmsError("Revenue report event time is unavailable.", "CONFLICT");
  }
  const utcOffset = zone === "GMT" ? "+00:00" : zone.replace(/^GMT/, "");
  return {
    date: `${year}-${month}-${day}`,
    minute,
    hour: `${hour}:00`,
    utcOffset,
    key: `${year}-${month}-${day}|${hour}:00|${utcOffset}`,
  };
}

function matchesEventHour(
  input: {
    timeZone: string;
    eventHourKey?: string;
    eventHourKeys?: ReadonlySet<string>;
    eventLocalDate?: string;
    eventLocalHour?: string;
  },
  timestamp: number,
) {
  const local = localHour(timestamp, input.timeZone);
  if (input.eventLocalDate !== undefined && input.eventLocalHour !== undefined) {
    return local.date === input.eventLocalDate && local.hour === input.eventLocalHour;
  }
  return input.eventHourKeys
    ? input.eventHourKeys.has(local.key)
    : local.key === input.eventHourKey;
}

function hourlySlotsForDate(date: string, timeZone: string) {
  const center = Date.parse(`${date}T00:00:00.000Z`);
  const slots = new Map<string, { hour: string; utcOffset: string; key: string }>();
  // Quarter-hour steps include zones whose offsets are not whole hours and retain
  // repeated local hours as separate slots when daylight saving time ends.
  for (
    let timestamp = center - 18 * 60 * 60 * 1000;
    timestamp <= center + 42 * 60 * 60 * 1000;
    timestamp += 15 * 60 * 1000
  ) {
    const local = localHour(timestamp, timeZone);
    if (local.date === date && local.minute === "00") {
      slots.set(local.key, { hour: local.hour, utcOffset: local.utcOffset, key: local.key });
    }
  }
  return [...slots.values()];
}

function emptyCurrencyTotal(): CurrencyTotal {
  return {
    orders: 0,
    ordersMissingSnapshot: 0,
    ordersMissingRefundAllocation: 0,
    ordersWithUnsupportedFees: 0,
    ordersMissingItemQuantity: 0,
    ordersMissingCouponIdentity: 0,
    grossSales: 0n,
    appliedCouponDiscounts: 0n,
    returns: 0n,
    netReturns: 0n,
    coupons: 0n,
    taxes: 0n,
    shipping: 0n,
    itemsSold: 0n,
    couponIdentities: new Set<string>(),
  };
}

/** Build a conservative saved-snapshot revenue summary using sale and refund event dates. */
function buildRevenueReportInternal(
  input: {
    orders: ReadonlyArray<RevenueReportOrder>;
    startDate: string;
    endDate: string;
    timeZone: string;
    interval: RevenueReportInterval;
    weekStartsOn: number;
    dateType: "created" | "paid" | "completed";
    eventHourKey?: string;
    eventHourKeys?: ReadonlySet<string>;
    eventLocalDate?: string;
    eventLocalHour?: string;
    couponSegmentKey?: string;
    allowRepeatedOrders?: boolean;
  },
  includeDailyTotals: boolean,
): RevenueReportResult {
  if (input.startDate > input.endDate) {
    throw new CmsError("The revenue report date range is invalid.", "BAD_REQUEST");
  }
  const totals = new Map<string, CurrencyTotal>();
  const seenOrderIds = new Set<string>();

  for (const order of input.orders) {
    if (seenOrderIds.has(order.orderId) && !input.allowRepeatedOrders) {
      throw new CmsError("Revenue report discovery returned a duplicate order.", "CONFLICT");
    }
    seenOrderIds.add(order.orderId);
    const paidAt = order.paidAt ?? order.placedAt;
    const saleReportable =
      reportable(order) &&
      !(input.dateType === "paid" && order.paymentStatus === "no_payment_required");
    const reportAt =
      input.dateType === "paid"
        ? paidAt
        : input.dateType === "completed"
          ? order.completedAt
          : order.placedAt;
    const date = reportAt ? localDate(reportAt, input.timeZone) : null;
    const saleInRange =
      saleReportable &&
      date !== null &&
      date >= input.startDate &&
      date <= input.endDate &&
      ((input.eventHourKey === undefined &&
        input.eventHourKeys === undefined &&
        input.eventLocalDate === undefined) ||
        (reportAt !== undefined && matchesEventHour(input, Date.parse(reportAt))));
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
    const refundsInRange: Array<(typeof recorded)[number]> = [];
    let refundsMissingTimestamp = false;
    for (const entry of recorded) {
      const timestamp = refundEventTimestamp(entry);
      if (timestamp === null) {
        refundsMissingTimestamp = true;
        continue;
      }
      const refundDate = refundEventDate(timestamp, input.timeZone);
      if (
        refundDate >= input.startDate &&
        refundDate <= input.endDate &&
        ((input.eventHourKey === undefined &&
          input.eventHourKeys === undefined &&
          input.eventLocalDate === undefined) ||
          matchesEventHour(input, timestamp))
      ) {
        refundsInRange.push(entry);
      }
    }
    if (!saleInRange && refundsInRange.length === 0 && !refundsMissingTimestamp && !unresolved) {
      continue;
    }
    if (!/^[A-Z]{3}$/.test(order.currency)) {
      throw new CmsError("Revenue report currency is unavailable.", "CONFLICT");
    }
    const total = totals.get(order.currency) ?? emptyCurrencyTotal();
    let saleItemQuantityMissing = false;
    if (saleInRange) {
      total.orders += 1;
      if (
        !order.items ||
        order.items.some((item) => !Number.isSafeInteger(item.quantity) || item.quantity <= 0)
      ) {
        saleItemQuantityMissing = true;
      } else {
        total.itemsSold += order.items.reduce((sum, item) => sum + BigInt(item.quantity), 0n);
      }
    }
    const snapshot = pricingSnapshotSchema.safeParse(order.pricingSnapshot);
    if (!snapshot.success && (saleInRange || refundsInRange.length > 0)) {
      total.ordersMissingSnapshot += 1;
      totals.set(order.currency, total);
      continue;
    }
    if (snapshot.success && snapshot.data.currency !== order.currency) {
      throw new CmsError("Revenue report currency does not match the saved order.", "CONFLICT");
    }
    const adjustments = snapshot.success ? snapshot.data.adjustments : undefined;
    const savedCouponRows = snapshot.success
      ? (snapshot.data.coupons ?? (snapshot.data.coupon ? [snapshot.data.coupon] : []))
      : [];
    const couponRows = input.couponSegmentKey
      ? savedCouponRows.filter((coupon) => couponSegmentKey(coupon) === input.couponSegmentKey)
      : savedCouponRows;
    const couponIdentityRows = input.couponSegmentKey ? savedCouponRows : couponRows;
    let couponAmount = 0n;
    let appliedCouponAmount = 0n;
    let configuredTax = 0;
    let salesSnapshotComplete = snapshot.success;
    if (snapshot.success && saleInRange) {
      couponAmount = couponRows.reduce((sum, coupon) => sum + BigInt(coupon.discount), 0n);
      if (couponIdentityRows.some((coupon) => !couponSegmentKey(coupon))) {
        total.ordersMissingCouponIdentity += 1;
      } else {
        for (const coupon of couponIdentityRows) {
          const identity = couponSegmentKey(coupon);
          if (identity) {
            total.couponIdentities.add(identity);
          }
        }
      }
      const allCouponAmount = savedCouponRows.reduce(
        (sum, coupon) => sum + BigInt(coupon.discount),
        0n,
      );
      appliedCouponAmount = allCouponAmount;
      const configuredDiscount = BigInt(adjustments?.discount ?? 0);
      if (
        allCouponAmount !== configuredDiscount &&
        (allCouponAmount > 0n || configuredDiscount > 0n)
      ) {
        total.ordersMissingSnapshot += 1;
        salesSnapshotComplete = false;
      }
      configuredTax = adjustments?.tax ?? 0;
      if (configuredTax !== (adjustments?.taxBreakdown?.taxAmount ?? 0)) {
        total.ordersMissingSnapshot += 1;
        salesSnapshotComplete = false;
      }
    }

    const recordedAmount = recorded.reduce((sum, entry) => sum + BigInt(entry.amount), 0n);
    const refundAllocationMissing =
      recordedAmount + BigInt(marketplaceRefund) !== BigInt(order.refundedAmount) ||
      unresolved ||
      marketplaceRefund > 0 ||
      refundsMissingTimestamp ||
      recorded.some(
        (entry) =>
          entry.currency !== order.currency ||
          (!entry.components && (refundsMissingTimestamp || refundsInRange.includes(entry))),
      );
    const refundItemQuantityMissing =
      refundAllocationMissing ||
      refundsMissingTimestamp ||
      unresolved ||
      marketplaceRefund > 0 ||
      refundsInRange.some((entry) => !entry.components);
    if (saleItemQuantityMissing || refundItemQuantityMissing) {
      total.ordersMissingItemQuantity += 1;
    }
    if (recorded.some((entry) => entry.currency !== order.currency)) {
      throw new CmsError("Revenue report refund currency does not match the order.", "CONFLICT");
    }
    if (refundAllocationMissing) {
      total.ordersMissingRefundAllocation += 1;
    }

    let returns = 0n;
    let netReturns = 0n;
    let refundedTax = 0n;
    let refundedShipping = 0n;
    for (const entry of recorded) {
      const components = entry.components;
      if (!components) {
        continue;
      }
      const componentAmount =
        components.items.reduce((sum, item) => sum + BigInt(item.amount), 0n) +
        (components.shipping ? BigInt(components.shipping.amount) : 0n) +
        components.fees.reduce((sum, fee) => sum + BigInt(fee.amount), 0n);
      if (componentAmount !== BigInt(entry.amount)) {
        throw new CmsError(
          "Revenue report refund components do not match the recorded amount.",
          "CONFLICT",
        );
      }
      if (!refundsInRange.includes(entry)) {
        continue;
      }
      total.itemsSold -= components.items.reduce((sum, item) => sum + BigInt(item.quantity), 0n);
      returns += components.items.reduce((sum, item) => sum + BigInt(item.amount), 0n);
      netReturns += components.items.reduce(
        (sum, item) => sum + BigInt(item.amount) - BigInt(item.taxAmount),
        0n,
      );
      refundedTax += components.items.reduce((sum, item) => sum + BigInt(item.taxAmount), 0n);
      if (components.shipping) {
        returns += BigInt(components.shipping.amount);
        refundedShipping +=
          BigInt(components.shipping.amount) - BigInt(components.shipping.taxAmount);
        refundedTax += BigInt(components.shipping.taxAmount);
      }
      for (const fee of components.fees) {
        returns += BigInt(fee.amount);
        netReturns += BigInt(fee.amount) - BigInt(fee.taxAmount);
        refundedTax += BigInt(fee.taxAmount);
      }
    }

    if (saleInRange && snapshot.success && salesSnapshotComplete) {
      const feeAmount = (adjustments?.fees ?? []).reduce(
        (sum, fee) => sum + BigInt(fee.amount),
        0n,
      );
      total.grossSales += BigInt(snapshot.data.subtotal) + feeAmount;
      total.appliedCouponDiscounts += appliedCouponAmount;
      total.coupons += couponAmount;
      total.taxes += BigInt(configuredTax);
      total.shipping += BigInt(adjustments?.shipping ?? 0);
    }
    if (!refundAllocationMissing) {
      total.returns += returns;
      total.netReturns += netReturns;
      total.taxes -= refundedTax;
      total.shipping -= refundedShipping;
    }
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
      const taxes = safeSignedAmount(total.taxes);
      const shipping = safeSignedAmount(total.shipping);
      const netSales = safeSignedAmount(
        total.grossSales - total.netReturns - total.appliedCouponDiscounts,
      );
      const totalSales = safeSignedAmount(
        total.grossSales -
          total.netReturns -
          total.appliedCouponDiscounts +
          total.taxes +
          total.shipping,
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
        itemsSold: total.ordersMissingItemQuantity === 0 ? safeSignedAmount(total.itemsSold) : null,
        couponCount:
          total.ordersMissingSnapshot === 0 && total.ordersMissingCouponIdentity === 0
            ? total.couponIdentities.size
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

  const eventDates = new Set<string>();
  if (includeDailyTotals) {
    for (const order of input.orders) {
      if (reportable(order)) {
        const reportAt =
          input.dateType === "paid" && order.paymentStatus !== "no_payment_required"
            ? (order.paidAt ?? order.placedAt)
            : input.dateType === "completed"
              ? order.completedAt
              : order.placedAt;
        if (reportAt) {
          const date = localDate(reportAt, input.timeZone);
          if (date >= input.startDate && date <= input.endDate) {
            eventDates.add(date);
          }
        }
      }
      const emptyLedger =
        order.refundLedger === undefined ||
        order.refundLedger === null ||
        emptyLedgerSchema.safeParse(order.refundLedger).success;
      const ledger = orderRefundLedgerSchema.safeParse(
        emptyLedger ? { orderId: order.orderId, entries: [] } : order.refundLedger,
      );
      if (!ledger.success || ledger.data.orderId !== order.orderId) {
        continue;
      }
      for (const entry of ledger.data.entries) {
        if (entry.status !== "recorded") {
          continue;
        }
        const timestamp = refundEventTimestamp(entry);
        if (timestamp === null) {
          continue;
        }
        const refundDate = refundEventDate(timestamp, input.timeZone);
        if (refundDate >= input.startDate && refundDate <= input.endDate) {
          eventDates.add(refundDate);
        }
      }
    }
  }
  const dailyTotalsByDate = includeDailyTotals
    ? [...eventDates]
        .sort((left, right) => left.localeCompare(right))
        .map((date) => {
          const report = buildRevenueReportInternal(
            { ...input, startDate: date, endDate: date, orders: input.orders },
            false,
          );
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
          const periodStart = period < input.startDate ? input.startDate : period;
          const periodEndCandidate = nextIntervalStart(period, input.interval);
          const dayBeforeNextPeriod = new Date(`${periodEndCandidate}T00:00:00.000Z`);
          dayBeforeNextPeriod.setUTCDate(dayBeforeNextPeriod.getUTCDate() - 1);
          const periodEnd =
            dayBeforeNextPeriod.toISOString().slice(0, 10) > input.endDate
              ? input.endDate
              : dayBeforeNextPeriod.toISOString().slice(0, 10);
          const report = buildRevenueReportInternal(
            { ...input, startDate: periodStart, endDate: periodEnd, orders: input.orders },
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
  const hourlyTotalsBySlot =
    includeDailyTotals && input.startDate === input.endDate && input.interval === "day"
      ? hourlySlotsForDate(input.startDate, input.timeZone).map(({ hour, utcOffset, key }) => {
          const report = buildRevenueReportInternal(
            { ...input, eventHourKey: key, orders: input.orders },
            false,
          );
          const currencies = new Map(
            report.totalsByCurrency.map((total) => [total.currency, total]),
          );
          for (const total of totalsByCurrency) {
            if (!currencies.has(total.currency)) {
              currencies.set(total.currency, emptyCurrencyTotals(total.currency));
            }
          }
          return {
            hour,
            utcOffset,
            totalsByCurrency: [...currencies.values()].sort((left, right) =>
              left.currency.localeCompare(right.currency),
            ),
          };
        })
      : [];
  const hourlyTotalsByHour =
    includeDailyTotals && input.startDate === input.endDate && input.interval === "day"
      ? (() => {
          const hours = new Set<string>();
          for (const slot of hourlySlotsForDate(input.startDate, input.timeZone)) {
            hours.add(slot.hour);
          }
          return [...hours].map((hour) => {
            const hourlyReport = buildRevenueReportInternal(
              {
                ...input,
                eventHourKey: undefined,
                eventHourKeys: undefined,
                eventLocalDate: input.startDate,
                eventLocalHour: hour,
              },
              false,
            );
            const currencies = new Map(
              hourlyReport.totalsByCurrency.map((total) => [total.currency, total]),
            );
            for (const total of totalsByCurrency) {
              if (!currencies.has(total.currency)) {
                currencies.set(total.currency, emptyCurrencyTotals(total.currency));
              }
            }
            return {
              hour,
              totalsByCurrency: [...currencies.values()].sort((left, right) =>
                left.currency.localeCompare(right.currency),
              ),
            };
          });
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
    refundDateBasis: "refund_event_date" as const,
    complete: totalsByCurrency.every(({ complete }) => complete),
    totalsByCurrency,
    interval: input.interval,
    totalsByInterval,
    dailyTotalsByDate,
    hourlyTotalsBySlot,
    hourlyTotalsByHour,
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
  segmentBy?: "coupon" | "product";
}) {
  const reportInput = {
    ...input,
    interval: input.interval ?? "week",
    weekStartsOn: input.weekStartsOn ?? defaultStoreWeekStartsOn,
    dateType: input.dateType ?? "paid",
  };
  const report = buildRevenueReportInternal(reportInput, true);
  if (!input.segmentBy) {
    return report;
  }
  if (input.segmentBy === "product") {
    if (
      report.totalsByCurrency.some(
        (total) =>
          total.ordersMissingSnapshot > 0 ||
          total.ordersMissingRefundAllocation > 0 ||
          total.ordersMissingCouponIdentity > 0,
      )
    ) {
      throw new CmsError(
        "Revenue product segments require complete order snapshots and refund allocations.",
        "CONFLICT",
      );
    }
    const byProduct = new Map<
      string,
      Array<RevenueReportOrder & { productSegmentShippingTax: number }>
    >();
    for (const order of input.orders) {
      const refundLedger = orderRefundLedgerSchema.safeParse(order.refundLedger);
      if (!refundLedger.success || refundLedger.data.orderId !== order.orderId) {
        throw new CmsError("Revenue product refund evidence is unavailable.", "CONFLICT");
      }
      const inRangeRefunds = refundLedger.data.entries.filter((entry) => {
        if (entry.status !== "recorded") {
          return false;
        }
        const timestamp = refundEventTimestamp(entry);
        if (timestamp === null) {
          return false;
        }
        const date = refundEventDate(timestamp, reportInput.timeZone);
        return date >= input.startDate && date <= input.endDate;
      });
      const saleInRange = inReportRange(order, reportInput);
      if (!saleInRange && inRangeRefunds.length === 0) {
        continue;
      }
      if (inRangeRefunds.some((entry) => !entry.components)) {
        throw new CmsError(
          "Revenue product segments require item-level refund allocations.",
          "CONFLICT",
        );
      }
      const snapshot = pricingSnapshotSchema.safeParse(order.pricingSnapshot);
      if (!snapshot.success) {
        throw new CmsError(
          "Revenue product segments require complete order snapshots.",
          "CONFLICT",
        );
      }
      const adjustments = snapshot.data.adjustments;
      const coupons = snapshot.data.coupons ?? (snapshot.data.coupon ? [snapshot.data.coupon] : []);
      const couponTotal = coupons.reduce((sum, coupon) => sum + BigInt(coupon.discount), 0n);
      if (couponTotal !== BigInt(adjustments?.discount ?? 0)) {
        throw new CmsError(
          "Revenue product segment coupon totals do not match the saved order discount.",
          "CONFLICT",
        );
      }
      const inputLines = order.items;
      if (
        !inputLines?.length ||
        inputLines.some(
          (item) =>
            !item.variantId ||
            !item.productId ||
            !Number.isSafeInteger(item.quantity) ||
            item.quantity <= 0 ||
            !Number.isSafeInteger(item.unitAmount) ||
            (item.unitAmount ?? -1) < 0,
        )
      ) {
        throw new CmsError(
          "Revenue product segments require saved product identity, quantity, and unit amount for every order item.",
          "CONFLICT",
        );
      }
      const lines = inputLines.map((item) => ({
        ...item,
        variantId: item.variantId!,
        productId: item.productId!,
      }));
      const lineSubtotal = lines.reduce(
        (sum, item) => sum + BigInt(item.unitAmount!) * BigInt(item.quantity),
        0n,
      );
      if (lineSubtotal !== BigInt(snapshot.data.subtotal)) {
        throw new CmsError(
          "Revenue product segments require line amounts that reconcile to the saved order subtotal.",
          "CONFLICT",
        );
      }
      const itemsByVariant = new Map(lines.map((line) => [line.variantId, line]));
      if (itemsByVariant.size !== lines.length) {
        throw new CmsError("Revenue product order lines are duplicated.", "CONFLICT");
      }
      const recordedRefundQuantities = new Map<string, bigint>();
      for (const entry of refundLedger.data.entries) {
        if (entry.status !== "recorded" || !entry.components) {
          continue;
        }
        for (const item of entry.components.items) {
          recordedRefundQuantities.set(
            item.variantId,
            (recordedRefundQuantities.get(item.variantId) ?? 0n) + BigInt(item.quantity),
          );
        }
      }
      for (const [variantId, quantity] of recordedRefundQuantities) {
        const line = itemsByVariant.get(variantId);
        if (line && quantity > BigInt(line.quantity)) {
          throw new CmsError(
            "Revenue product refund quantity exceeds its saved order line.",
            "CONFLICT",
          );
        }
      }
      const discountsByVariant = new Map<string, bigint>();
      for (const coupon of coupons) {
        if (coupon.discount > 0 && !coupon.lineDiscounts) {
          throw new CmsError(
            "Revenue product segments require a saved line allocation for every applied coupon.",
            "CONFLICT",
          );
        }
        const couponVariants = new Set<string>();
        for (const allocation of coupon.lineDiscounts ?? []) {
          if (
            !itemsByVariant.has(allocation.variantId) ||
            couponVariants.has(allocation.variantId)
          ) {
            throw new CmsError("Revenue product coupon allocation is inconsistent.", "CONFLICT");
          }
          couponVariants.add(allocation.variantId);
          discountsByVariant.set(
            allocation.variantId,
            (discountsByVariant.get(allocation.variantId) ?? 0n) + BigInt(allocation.amount),
          );
        }
        const couponLineTotal = (coupon.lineDiscounts ?? []).reduce(
          (sum, allocation) => sum + BigInt(allocation.amount),
          0n,
        );
        if (couponLineTotal !== BigInt(coupon.discount)) {
          throw new CmsError("Revenue product coupon allocation is incomplete.", "CONFLICT");
        }
      }
      const taxBreakdown = adjustments?.taxBreakdown;
      const taxLines = taxBreakdown?.lines ?? [];
      const taxLinesByVariant = new Map(taxLines.map((line) => [line.variantId, line]));
      if (
        taxLinesByVariant.size !== taxLines.length ||
        taxLines.some((line) => !itemsByVariant.has(line.variantId)) ||
        (taxBreakdown?.shipping && taxBreakdown.shipping.amount !== (adjustments?.shipping ?? 0))
      ) {
        throw new CmsError("Revenue product tax allocation is inconsistent.", "CONFLICT");
      }
      const shippingTax = taxBreakdown?.shipping?.taxAmount ?? 0;
      if (
        (adjustments?.tax ?? 0) > 0 &&
        (!taxBreakdown || (!taxLines.length && (adjustments.tax ?? 0) !== shippingTax))
      ) {
        throw new CmsError(
          "Revenue product segments require saved product and shipping tax allocations.",
          "CONFLICT",
        );
      }
      const lineAmountsByVariant = new Map<string, { netSales: bigint; tax: bigint }>();
      for (const line of lines) {
        const subtotal = BigInt(line.unitAmount!) * BigInt(line.quantity);
        const discount = discountsByVariant.get(line.variantId) ?? 0n;
        const expectedAmount = subtotal - discount;
        if (expectedAmount < 0n) {
          throw new CmsError("Revenue product coupon exceeds its item subtotal.", "CONFLICT");
        }
        const taxLine = taxLinesByVariant.get(line.variantId);
        if (taxLine) {
          const taxTotal = taxLine.taxes.reduce((sum, tax) => sum + BigInt(tax.amount), 0n);
          const inclusiveAmountValid =
            taxLine.baseTaxAmount === undefined
              ? taxLine.amount === taxLine.grossAmount
              : taxLine.baseTaxAmount <= taxLine.amount &&
                BigInt(taxLine.amount) - BigInt(taxLine.baseTaxAmount) ===
                  BigInt(taxLine.netAmount);
          const amountValid =
            taxLine.amount === Number(expectedAmount) ||
            (taxBreakdown?.priceBasis === "inclusive" && inclusiveAmountValid);
          if (
            !amountValid ||
            taxTotal !== BigInt(taxLine.taxAmount) ||
            BigInt(taxLine.netAmount) + BigInt(taxLine.taxAmount) !== BigInt(taxLine.grossAmount)
          ) {
            throw new CmsError("Revenue product tax allocation is inconsistent.", "CONFLICT");
          }
        } else if ((adjustments?.tax ?? 0) > shippingTax) {
          throw new CmsError(
            "Revenue product segments require a saved tax allocation for every product line.",
            "CONFLICT",
          );
        }
        lineAmountsByVariant.set(line.variantId, {
          netSales: taxLine ? BigInt(taxLine.netAmount) : expectedAmount,
          tax: BigInt(taxLine?.taxAmount ?? 0),
        });
      }
      const totalQuantity = lines.reduce((sum, line) => sum + BigInt(line.quantity), 0n);
      const allocateQuantityAmount = (amount: number, quantity: bigint, repeatCount: number) =>
        roundQuantityShare(amount, quantity * BigInt(repeatCount), totalQuantity);
      const productItems = new Map<string, Array<(typeof lines)[number]>>();
      for (const line of lines) {
        const productLines = productItems.get(line.productId) ?? [];
        productLines.push(line);
        productItems.set(line.productId, productLines);
      }
      for (const [productId, productLines] of productItems) {
        const productNetSales = productLines.reduce(
          (sum, item) => sum + lineAmountsByVariant.get(item.variantId)!.netSales,
          0n,
        );
        const productTax = productLines.reduce(
          (sum, item) => sum + lineAmountsByVariant.get(item.variantId)!.tax,
          0n,
        );
        const productQuantity = productLines.reduce((sum, item) => sum + BigInt(item.quantity), 0n);
        const couponJoinFactor = Math.max(1, coupons.length);
        const productShipping = allocateQuantityAmount(
          adjustments?.shipping ?? 0,
          productQuantity,
          couponJoinFactor,
        );
        const productShippingTax = allocateQuantityAmount(
          shippingTax,
          productQuantity,
          couponJoinFactor,
        );
        const couponJoinTotal = couponTotal * BigInt(productLines.length);
        const scaledNetSales = productNetSales * BigInt(couponJoinFactor);
        const scaledProductTax = productTax * BigInt(couponJoinFactor);
        const scaledShippingTax = BigInt(productShippingTax);
        const scaledShipping = BigInt(productShipping);
        const syntheticTax = scaledProductTax + scaledShippingTax;
        const syntheticSubtotal = scaledNetSales + couponJoinTotal;
        if (
          syntheticSubtotal > BigInt(Number.MAX_SAFE_INTEGER) ||
          couponJoinTotal > BigInt(Number.MAX_SAFE_INTEGER) ||
          syntheticTax > BigInt(Number.MAX_SAFE_INTEGER) ||
          scaledShipping > BigInt(Number.MAX_SAFE_INTEGER)
        ) {
          throw new CmsError("Revenue report amount exceeds supported bounds.", "CONFLICT");
        }
        const syntheticCoupons = coupons.map((coupon) => ({
          ...(coupon.couponId ? { couponId: coupon.couponId } : null),
          ...(coupon.code ? { code: coupon.code } : null),
          discount: safeAmount(BigInt(coupon.discount) * BigInt(productLines.length)),
        }));
        const repeatedProductLines = Array.from(
          { length: couponJoinFactor },
          () => productLines,
        ).flat();
        const productRefundEntries: Array<
          z.infer<typeof orderRefundLedgerSchema>["entries"][number]
        > = [];
        const productRefundCounterOrders: Array<
          RevenueReportOrder & { productSegmentShippingTax: number }
        > = [];
        for (const entry of inRangeRefunds) {
          const components = entry.components;
          if (!components) {
            continue;
          }
          const unmatchedItem = components.items.find(
            (item) => !itemsByVariant.has(item.variantId),
          );
          if (unmatchedItem) {
            throw new CmsError(
              "Revenue product refund refers to an unknown saved order line.",
              "CONFLICT",
            );
          }
          if (components.items.length === 0) {
            throw new CmsError(
              "Revenue product segments cannot attribute a refund without a product line.",
              "CONFLICT",
            );
          }
          const productRefundItems = components.items.filter(
            (item) => itemsByVariant.get(item.variantId)?.productId === productId,
          );
          if (productRefundItems.length === 0) {
            continue;
          }
          const totalRefundQuantity = components.items.reduce(
            (sum, item) => sum + BigInt(item.quantity),
            0n,
          );
          const productRefundQuantity = productRefundItems.reduce(
            (sum, item) => sum + BigInt(item.quantity),
            0n,
          );
          const refundShipping = components.shipping;
          const allocatedShipping = refundShipping
            ? roundQuantityShare(refundShipping.amount, productRefundQuantity, totalRefundQuantity)
            : 0;
          const allocatedShippingTaxes = (refundShipping?.taxes ?? []).map((tax) => ({
            rateId: tax.rateId,
            amount: roundQuantityShare(tax.amount, productRefundQuantity, totalRefundQuantity),
          }));
          const allocatedShippingTax = allocatedShippingTaxes.reduce(
            (sum, tax) => sum + tax.amount,
            0,
          );
          if (allocatedShippingTax > allocatedShipping) {
            throw new CmsError(
              "Revenue product refund tax allocation is inconsistent.",
              "CONFLICT",
            );
          }
          const productRefundAmount =
            productRefundItems.reduce((sum, item) => sum + BigInt(item.amount), 0n) +
            BigInt(allocatedShipping);
          if (productRefundAmount <= 0n || productRefundAmount > BigInt(Number.MAX_SAFE_INTEGER)) {
            throw new CmsError("Revenue report amount exceeds supported bounds.", "CONFLICT");
          }
          const productRefundShipping =
            refundShipping && allocatedShipping > 0
              ? {
                  ...refundShipping,
                  amount: allocatedShipping,
                  taxAmount: allocatedShippingTax,
                  taxes: allocatedShippingTaxes,
                }
              : undefined;
          productRefundEntries.push({
            ...entry,
            amount: Number(productRefundAmount),
            components: {
              items: productRefundItems,
              ...(productRefundShipping ? { shipping: productRefundShipping } : null),
              fees: [],
            },
          });
          const timestamp = refundEventTimestamp(entry);
          if (timestamp === null) {
            continue;
          }
          const refundDate = new Date(timestamp).toISOString();
          const counterOrderId = `${order.orderId}:product-refund:${entry.requestId}`;
          productRefundCounterOrders.push({
            orderId: counterOrderId,
            placedAt: refundDate,
            paidAt: refundDate,
            completedAt: refundDate,
            status: "paid",
            paymentStatus: "paid",
            currency: order.currency,
            refundedAmount: 0,
            items: [],
            pricingSnapshot: {
              currency: order.currency,
              subtotal: 0,
              adjustments: { discount: 0, tax: 0, taxBreakdown: { taxAmount: 0 }, shipping: 0 },
            },
            refundLedger: { orderId: counterOrderId, entries: [] },
            productSegmentShippingTax: 0,
          });
        }
        const productRefundedAmount = productRefundEntries.reduce(
          (sum, entry) => sum + entry.amount,
          0,
        );
        const productOrders = byProduct.get(productId) ?? [];
        productOrders.push(
          {
            ...order,
            items: repeatedProductLines,
            pricingSnapshot: {
              currency: order.currency,
              subtotal: Number(syntheticSubtotal),
              adjustments: {
                discount: Number(couponJoinTotal),
                tax: Number(syntheticTax),
                taxBreakdown: { taxAmount: Number(syntheticTax) },
                shipping: Number(scaledShipping),
              },
              ...(syntheticCoupons.length ? { coupons: syntheticCoupons } : null),
            },
            refundLedger: { orderId: order.orderId, entries: productRefundEntries },
            refundedAmount: productRefundedAmount,
            marketplaceRefundedAmount: 0,
            productSegmentShippingTax: Number(scaledShippingTax),
          },
          ...productRefundCounterOrders.map((counter) => ({
            ...counter,
            productSegmentShippingTax: 0,
          })),
        );
        byProduct.set(productId, productOrders);
      }
    }
    const buildProductSegments = (startDate: string, endDate: string) =>
      [...byProduct.keys()]
        .sort((left, right) => left.localeCompare(right))
        .flatMap((productId) => {
          const segmented = buildRevenueReportInternal(
            { ...reportInput, startDate, endDate, orders: byProduct.get(productId)! },
            false,
          );
          if (!segmented.totalsByCurrency.some((total) => total.orders > 0)) {
            return [];
          }
          const shippingTaxByCurrency = new Map<string, bigint>();
          for (const order of byProduct.get(productId)!) {
            const orderInRange = inReportRange(order, { ...reportInput, startDate, endDate });
            if (orderInRange) {
              shippingTaxByCurrency.set(
                order.currency,
                (shippingTaxByCurrency.get(order.currency) ?? 0n) +
                  BigInt(order.productSegmentShippingTax),
              );
            }
            const ledger = orderRefundLedgerSchema.safeParse(order.refundLedger);
            if (!ledger.success || ledger.data.orderId !== order.orderId) {
              continue;
            }
            for (const entry of ledger.data.entries) {
              if (entry.status !== "recorded" || !entry.components?.shipping) {
                continue;
              }
              const timestamp = refundEventTimestamp(entry);
              if (timestamp === null) {
                continue;
              }
              const refundDate = refundEventDate(timestamp, reportInput.timeZone);
              const refundInRange = refundDate >= startDate && refundDate <= endDate;
              if (refundInRange) {
                shippingTaxByCurrency.set(
                  order.currency,
                  (shippingTaxByCurrency.get(order.currency) ?? 0n) -
                    BigInt(entry.components.shipping.taxAmount),
                );
              }
            }
          }
          return [
            {
              segmentId: productId,
              segmentLabel: `Product ${productId}`,
              totalsByCurrency: segmented.totalsByCurrency.map((total) => ({
                ...total,
                grossSales: null,
                taxes:
                  total.taxes === null
                    ? null
                    : safeSignedAmount(
                        BigInt(total.taxes) - (shippingTaxByCurrency.get(total.currency) ?? 0n),
                      ),
              })),
            },
          ];
        });
    return {
      ...report,
      segments: buildProductSegments(input.startDate, input.endDate),
      totalsByInterval: report.totalsByInterval.map((period) => {
        const next = nextIntervalStart(period.intervalStart, reportInput.interval);
        const periodStart =
          period.intervalStart < input.startDate ? input.startDate : period.intervalStart;
        const nextDate = new Date(`${next}T00:00:00.000Z`);
        nextDate.setUTCDate(nextDate.getUTCDate() - 1);
        const endDate = nextDate.toISOString().slice(0, 10);
        return {
          ...period,
          segments: buildProductSegments(
            periodStart,
            endDate > input.endDate ? input.endDate : endDate,
          ),
        };
      }),
    };
  }
  const couponIdentityMissingInRange = input.orders.some((order) => {
    const snapshot = pricingSnapshotSchema.safeParse(order.pricingSnapshot);
    if (!snapshot.success) {
      return false;
    }
    const coupons = snapshot.data.coupons ?? (snapshot.data.coupon ? [snapshot.data.coupon] : []);
    if (!coupons.some((coupon) => !coupon.code)) {
      return false;
    }
    const reportAt =
      reportInput.dateType === "paid"
        ? (order.paidAt ?? order.placedAt)
        : reportInput.dateType === "completed"
          ? order.completedAt
          : order.placedAt;
    const saleReportable =
      reportable(order) &&
      !(reportInput.dateType === "paid" && order.paymentStatus === "no_payment_required");
    if (
      saleReportable &&
      reportAt &&
      localDate(reportAt, reportInput.timeZone) >= reportInput.startDate &&
      localDate(reportAt, reportInput.timeZone) <= reportInput.endDate
    ) {
      return true;
    }
    const ledger = orderRefundLedgerSchema.safeParse(order.refundLedger);
    return (
      ledger.success &&
      ledger.data.orderId === order.orderId &&
      ledger.data.entries.some((entry) => {
        if (entry.status !== "recorded") {
          return false;
        }
        const timestamp = refundEventTimestamp(entry);
        if (timestamp === null) {
          return false;
        }
        const date = refundEventDate(timestamp, reportInput.timeZone);
        return date >= reportInput.startDate && date <= reportInput.endDate;
      })
    );
  });
  if (
    couponIdentityMissingInRange ||
    report.totalsByCurrency.some((total) => total.ordersMissingCouponIdentity > 0)
  ) {
    throw new CmsError(
      "Revenue coupon segments require an identity for every applied coupon.",
      "CONFLICT",
    );
  }
  if (
    report.totalsByCurrency.some(
      (total) => total.ordersMissingSnapshot > 0 || total.ordersMissingRefundAllocation > 0,
    )
  ) {
    throw new CmsError(
      "Revenue coupon segments require complete order snapshots and refund allocations.",
      "CONFLICT",
    );
  }

  const segmentLabels = new Map<string, { id: string; label: string }>();
  for (const order of input.orders) {
    const snapshot = pricingSnapshotSchema.safeParse(order.pricingSnapshot);
    if (!snapshot.success) {
      continue;
    }
    const couponRows =
      snapshot.data.coupons ?? (snapshot.data.coupon ? [snapshot.data.coupon] : []);
    for (const coupon of couponRows) {
      const key = couponSegmentKey(coupon);
      if (!key || segmentLabels.has(key)) {
        continue;
      }
      const id = couponSegmentIdentity(key);
      segmentLabels.set(key, { id, label: coupon.code?.trim() || `Coupon ${id}` });
    }
  }

  const segmentKeys = [...segmentLabels.keys()].sort((left, right) => {
    const labelComparison = segmentLabels
      .get(left)!
      .label.localeCompare(segmentLabels.get(right)!.label);
    return labelComparison || left.localeCompare(right);
  });
  const segmentReport = (
    segmentKey: string,
    startDate: string,
    endDate: string,
  ): RevenueReportSegment | null => {
    const orders = input.orders.flatMap((order) => {
      const snapshot = pricingSnapshotSchema.safeParse(order.pricingSnapshot);
      if (!snapshot.success) {
        return [];
      }
      const coupons = snapshot.data.coupons ?? (snapshot.data.coupon ? [snapshot.data.coupon] : []);
      const applies = coupons.some((coupon) => couponSegmentKey(coupon) === segmentKey);
      return applies ? Array.from({ length: coupons.length }, () => order) : [];
    });
    const segmented = buildRevenueReportInternal(
      {
        ...reportInput,
        orders,
        startDate,
        endDate,
        couponSegmentKey: segmentKey,
        allowRepeatedOrders: true,
      },
      false,
    );
    if (!segmented.totalsByCurrency.some((total) => total.orders > 0 || (total.returns ?? 0) > 0)) {
      return null;
    }
    return {
      segmentId: segmentLabels.get(segmentKey)?.id ?? couponSegmentIdentity(segmentKey),
      segmentLabel: segmentLabels.get(segmentKey)?.label ?? couponSegmentIdentity(segmentKey),
      totalsByCurrency: segmented.totalsByCurrency,
    };
  };

  const segments = segmentKeys.flatMap((segmentKey) => {
    const segment = segmentReport(segmentKey, input.startDate, input.endDate);
    return segment ? [segment] : [];
  });
  const totalsByInterval = report.totalsByInterval.map((period) => {
    const next = nextIntervalStart(period.intervalStart, reportInput.interval);
    const startDate =
      period.intervalStart < input.startDate ? input.startDate : period.intervalStart;
    const nextDate = new Date(`${next}T00:00:00.000Z`);
    nextDate.setUTCDate(nextDate.getUTCDate() - 1);
    const endDate = nextDate.toISOString().slice(0, 10);
    const clippedEndDate = endDate > input.endDate ? input.endDate : endDate;
    const periodSegments = segmentKeys.flatMap((segmentKey) => {
      const segment = segmentReport(segmentKey, startDate, clippedEndDate);
      return segment ? [segment] : [];
    });
    return { ...period, segments: periodSegments };
  });
  return { ...report, segments, totalsByInterval };
}
