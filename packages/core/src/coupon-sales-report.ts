import { CmsError } from "@tanstack/cms-core";
import { z } from "zod";

const amountSchema = z.int().nonnegative().safe();
const couponEntrySchema = z.object({
  code: z.string().trim().min(1).max(64),
  discount: amountSchema,
});
const pricingSnapshotSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  adjustments: z.object({ discount: amountSchema.optional() }).optional(),
  coupon: couponEntrySchema.optional(),
  coupons: z.array(couponEntrySchema).max(100).optional(),
});

export type CouponSalesReportOrder = {
  orderId: string;
  placedAt: string;
  status: string;
  paymentStatus: string;
  currency: string;
  pricingSnapshot: unknown;
};

export type CouponSalesReportInput = {
  orders: ReadonlyArray<CouponSalesReportOrder>;
  startDate: string;
  endDate: string;
  timeZone: string;
  search?: string;
  couponCode?: string;
  couponCodes?: ReadonlyArray<string>;
  cursor?: string;
  limit?: number;
  sortBy?: "couponCode" | "orders" | "amountDiscounted";
  direction?: "asc" | "desc";
};

type CouponAccumulator = { amountDiscounted: bigint; orderIds: Set<string> };
type CurrencyAccumulator = { amountDiscounted: bigint; orderIds: Set<string> };

function localDate(placedAt: string, timeZone: string) {
  const date = new Date(placedAt);
  if (!Number.isFinite(date.getTime())) {
    throw new CmsError("Order placement time is unavailable for reporting.", "CONFLICT");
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
    throw new CmsError("The store time zone is unavailable for reporting.", "CONFLICT");
  }
  const values = new Map(parts.map(({ type, value }) => [type, value]));
  const year = values.get("year");
  const month = values.get("month");
  const day = values.get("day");
  if (!year || !month || !day) {
    throw new CmsError("Order placement time is unavailable for reporting.", "CONFLICT");
  }
  return `${year}-${month}-${day}`;
}

function reportableOrder(order: CouponSalesReportOrder) {
  return (
    ["processing", "paid", "fulfilled", "partially_refunded", "refunded"].includes(order.status) &&
    ["paid", "no_payment_required", "partially_refunded", "refunded"].includes(order.paymentStatus)
  );
}

function compareText(left: string, right: string) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function safeAmount(value: bigint, label: string) {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new CmsError(`Coupon report ${label} exceeds supported bounds.`, "CONFLICT");
  }
  return Number(value);
}

export function buildCouponSalesReport(input: CouponSalesReportInput) {
  const couponTotals = new Map<string, CouponAccumulator>();
  const currencyTotals = new Map<string, CurrencyAccumulator>();
  const seenOrderIds = new Set<string>();
  let ordersIncluded = 0;
  let ordersMissingCouponSnapshot = 0;

  for (const order of input.orders) {
    if (seenOrderIds.has(order.orderId)) {
      throw new CmsError("Coupon report order discovery returned a duplicate order.", "CONFLICT");
    }
    seenOrderIds.add(order.orderId);
    if (!reportableOrder(order)) {
      continue;
    }
    const orderDate = localDate(order.placedAt, input.timeZone);
    if (orderDate < input.startDate || orderDate > input.endDate) {
      continue;
    }
    ordersIncluded += 1;
    if (!Number.isSafeInteger(ordersIncluded)) {
      throw new CmsError("Coupon report order totals exceed supported bounds.", "CONFLICT");
    }

    const snapshot = pricingSnapshotSchema.safeParse(order.pricingSnapshot);
    if (!snapshot.success) {
      ordersMissingCouponSnapshot += 1;
      continue;
    }
    if (snapshot.data.currency !== order.currency) {
      throw new CmsError("Coupon report currency does not match the saved order.", "CONFLICT");
    }
    const coupons = snapshot.data.coupons ?? (snapshot.data.coupon ? [snapshot.data.coupon] : []);
    const configuredDiscount = BigInt(snapshot.data.adjustments?.discount ?? 0);
    const couponDiscount = coupons.reduce((total, coupon) => total + BigInt(coupon.discount), 0n);
    if (new Set(coupons.map(({ code }) => code.toUpperCase())).size !== coupons.length) {
      throw new CmsError("Coupon report order has duplicate coupon codes.", "CONFLICT");
    }
    if (coupons.length > 0 && couponDiscount !== configuredDiscount) {
      throw new CmsError(
        "Coupon report discount does not match the saved pricing snapshot.",
        "CONFLICT",
      );
    }
    if (coupons.length === 0 && configuredDiscount > 0n) {
      ordersMissingCouponSnapshot += 1;
      continue;
    }
    if (coupons.length === 0) {
      continue;
    }

    const currencyKey = order.currency;
    const currencyTotal = currencyTotals.get(currencyKey) ?? {
      amountDiscounted: 0n,
      orderIds: new Set<string>(),
    };
    currencyTotal.amountDiscounted += couponDiscount;
    currencyTotal.orderIds.add(order.orderId);
    currencyTotals.set(currencyKey, currencyTotal);

    for (const coupon of coupons) {
      const key = `${coupon.code}\u0000${currencyKey}`;
      const total = couponTotals.get(key) ?? { amountDiscounted: 0n, orderIds: new Set<string>() };
      total.amountDiscounted += BigInt(coupon.discount);
      total.orderIds.add(order.orderId);
      couponTotals.set(key, total);
    }
  }

  const search = input.search?.trim().toLocaleLowerCase("en-US");
  const exactCodes = new Set(
    [input.couponCode, ...(input.couponCodes ?? [])].flatMap((code) =>
      code?.trim() ? [code.trim().toLocaleUpperCase("en-US")] : [],
    ),
  );
  const direction = input.direction === "asc" ? 1 : -1;
  const sortBy = input.sortBy ?? "amountDiscounted";
  const allItems = [...couponTotals.entries()]
    .map(([key, total]) => {
      const [couponCode, currency] = key.split("\u0000");
      return {
        couponCode: couponCode ?? "",
        currency: currency ?? "",
        orders: total.orderIds.size,
        amountDiscounted: safeAmount(total.amountDiscounted, "amount"),
      };
    })
    .sort((left, right) => {
      const primary =
        sortBy === "couponCode"
          ? compareText(left.couponCode, right.couponCode)
          : sortBy === "orders"
            ? left.orders - right.orders
            : left.amountDiscounted - right.amountDiscounted;
      return primary === 0
        ? compareText(left.couponCode, right.couponCode) ||
            compareText(left.currency, right.currency)
        : primary * direction;
    });
  const filteredItems = allItems.filter(
    (item) =>
      (!search || item.couponCode.toLocaleLowerCase("en-US").includes(search)) &&
      (exactCodes.size === 0 || exactCodes.has(item.couponCode.toLocaleUpperCase("en-US"))),
  );
  const offset = Number(input.cursor ?? 0);
  const limit = input.limit ?? 50;
  const items = filteredItems.slice(offset, offset + limit);
  const nextCursor =
    offset + items.length < filteredItems.length ? String(offset + items.length) : null;

  return {
    startDate: input.startDate,
    endDate: input.endDate,
    timeZone: input.timeZone,
    dateBasis: "order_placement" as const,
    ordersIncluded,
    ordersMissingCouponSnapshot,
    complete: ordersMissingCouponSnapshot === 0,
    totalsByCurrency: [...currencyTotals.entries()]
      .sort(([left], [right]) => compareText(left, right))
      .map(([currency, total]) => ({
        currency,
        discountedOrders: total.orderIds.size,
        amountDiscounted: safeAmount(total.amountDiscounted, "currency total"),
      })),
    items,
    nextCursor,
  };
}
