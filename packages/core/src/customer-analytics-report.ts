import { CmsError } from "@tanstack/cms-core";
import { z } from "zod";
import { storeCalendarDateRange } from "./sale-pricing.ts";

const idSchema = z.string().trim().min(1).max(256);
const amountSchema = z.int().nonnegative().safe();
const currencySchema = z.string().regex(/^[A-Z]{3}$/);
const reportableStatuses = new Set(["on-hold", "processing", "fulfilled"]);

export type CustomerAnalyticsOrder = {
  orderId: string;
  placedAt: string;
  status: string;
  customerEmail?: string | null;
  amount: number;
  refundedAmount: number;
  currency: string;
};

export type CustomerAnalyticsInput = {
  orders: ReadonlyArray<CustomerAnalyticsOrder>;
  startDate: string;
  endDate: string;
  timeZone: string;
  search?: string;
  sortBy?: "email" | "orderCount" | "totalSpend" | "firstOrderAt" | "lastOrderAt";
  direction?: "asc" | "desc";
  limit?: number;
  cursor?: string;
};

function localDate(placedAt: string, timeZone: string) {
  const timestamp = Date.parse(placedAt);
  if (!Number.isFinite(timestamp)) {
    throw new CmsError("Customer analytics order date is unavailable.", "CONFLICT");
  }
  let parts: Array<Intl.DateTimeFormatPart>;
  try {
    parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(timestamp);
  } catch {
    throw new CmsError("The store time zone is unavailable for reporting.", "CONFLICT");
  }
  const fields = new Map(parts.map(({ type, value }) => [type, value]));
  const year = fields.get("year");
  const month = fields.get("month");
  const day = fields.get("day");
  if (!year || !month || !day) {
    throw new CmsError("Customer analytics order date is unavailable.", "CONFLICT");
  }
  return `${year}-${month}-${day}`;
}

function normalizedEmail(value: string | null | undefined) {
  const parsed = z.email().max(254).safeParse(value?.trim());
  return parsed.success ? parsed.data.toLowerCase() : undefined;
}

export function buildCustomerAnalyticsReport(input: CustomerAnalyticsInput) {
  if (
    !z.iso.date().safeParse(input.startDate).success ||
    !z.iso.date().safeParse(input.endDate).success ||
    input.startDate > input.endDate ||
    !storeCalendarDateRange({
      startDate: input.startDate,
      endDate: input.endDate,
      timeZone: input.timeZone,
    })
  ) {
    throw new CmsError("The customer analytics date range is invalid.", "BAD_REQUEST");
  }

  const seenOrderIds = new Set<string>();
  const groups = new Map<
    string,
    {
      email: string;
      currency: string;
      orderCount: number;
      totalSpend: bigint;
      firstOrderAt: string;
      lastOrderAt: string;
    }
  >();

  for (const value of input.orders) {
    const orderId = idSchema.safeParse(value.orderId);
    if (!orderId.success || seenOrderIds.has(orderId.data)) {
      throw new CmsError(
        "Customer analytics discovery returned a duplicate or invalid order.",
        "CONFLICT",
      );
    }
    seenOrderIds.add(orderId.data);
    if (!reportableStatuses.has(value.status)) {
      continue;
    }

    const date = localDate(value.placedAt, input.timeZone);
    if (date < input.startDate || date > input.endDate) {
      continue;
    }
    const email = normalizedEmail(value.customerEmail);
    if (!email) {
      continue;
    }
    const currency = currencySchema.safeParse(value.currency);
    const amount = amountSchema.safeParse(value.amount);
    const refundedAmount = amountSchema.safeParse(value.refundedAmount);
    if (
      !currency.success ||
      !amount.success ||
      !refundedAmount.success ||
      refundedAmount.data > amount.data
    ) {
      throw new CmsError("Customer analytics order money is unavailable.", "CONFLICT");
    }

    const key = `${email}\u0000${currency.data}`;
    const current = groups.get(key) ?? {
      email,
      currency: currency.data,
      orderCount: 0,
      totalSpend: 0n,
      firstOrderAt: date,
      lastOrderAt: date,
    };
    current.orderCount += 1;
    current.totalSpend += BigInt(amount.data - refundedAmount.data);
    if (
      !Number.isSafeInteger(current.orderCount) ||
      current.totalSpend > BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      throw new CmsError("Customer analytics totals exceed supported bounds.", "CONFLICT");
    }
    if (date < current.firstOrderAt) {
      current.firstOrderAt = date;
    }
    if (date > current.lastOrderAt) {
      current.lastOrderAt = date;
    }
    groups.set(key, current);
  }

  const search = input.search?.trim().toLowerCase() ?? "";
  const sortBy = input.sortBy ?? "email";
  const direction = input.direction ?? "asc";
  const limit = input.limit ?? 50;
  const offset = input.cursor === undefined ? 0 : Number(input.cursor);
  if (
    (input.search !== undefined && input.search.length > 254) ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 100 ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    (input.cursor !== undefined && !/^\d{1,16}$/.test(input.cursor))
  ) {
    throw new CmsError("Customer analytics pagination or search is invalid.", "BAD_REQUEST");
  }

  const customers = [...groups.values()]
    .filter((group) => !search || group.email.includes(search))
    .sort((left, right) => {
      if (sortBy === "totalSpend") {
        const currencyComparison = left.currency.localeCompare(right.currency);
        if (currencyComparison !== 0) {
          return currencyComparison;
        }
      }
      const comparison =
        sortBy === "totalSpend"
          ? left.totalSpend < right.totalSpend
            ? -1
            : left.totalSpend > right.totalSpend
              ? 1
              : 0
          : sortBy === "orderCount"
            ? left.orderCount - right.orderCount
            : sortBy === "firstOrderAt" || sortBy === "lastOrderAt"
              ? left[sortBy].localeCompare(right[sortBy])
              : left.email.localeCompare(right.email);
      const directedComparison = direction === "desc" ? comparison * -1 : comparison;
      return (
        directedComparison ||
        left.email.localeCompare(right.email) ||
        left.currency.localeCompare(right.currency)
      );
    })
    .map((group) => {
      const totalSpend = Number(group.totalSpend);
      return {
        email: group.email,
        currency: group.currency,
        orderCount: group.orderCount,
        totalSpend,
        averageOrderValue: Math.floor(
          (totalSpend + Math.floor(group.orderCount / 2)) / group.orderCount,
        ),
        firstOrderAt: group.firstOrderAt,
        lastOrderAt: group.lastOrderAt,
      };
    });
  const customerCount = customers.length;
  if (offset > customerCount) {
    throw new CmsError("Customer analytics cursor is outside the result set.", "BAD_REQUEST");
  }
  const nextOffset = offset + limit;

  return {
    startDate: input.startDate,
    endDate: input.endDate,
    timeZone: input.timeZone,
    identityBasis: "normalized_order_email" as const,
    spendBasis: "order_amount_less_recorded_refunds" as const,
    search: input.search?.trim() ?? "",
    sortBy,
    direction,
    limit,
    customers: customers.slice(offset, nextOffset),
    customerCount,
    nextCursor: nextOffset < customerCount ? String(nextOffset) : null,
  };
}
