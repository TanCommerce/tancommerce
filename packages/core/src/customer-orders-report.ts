import { CmsError } from "@tanstack/cms-core";
import { z } from "zod";
import { storeCalendarDateRange } from "./sale-pricing.ts";

export const customerReportOrderStatuses = ["on-hold", "processing", "fulfilled"] as const;

export type CustomerOrdersReportOrder = {
  orderId: string;
  placedAt: string;
  status: string;
  shopperKind?: "account" | "guest" | null;
  customerEmail?: string | null;
};

export type CustomerOrdersReportInput = {
  orders: ReadonlyArray<CustomerOrdersReportOrder>;
  startDate: string;
  endDate: string;
  timeZone: string;
};

type ShopperCounts = { accountOrders: number; guestOrders: number; unclassifiedOrders: number };
type DailyShopperCounts = ShopperCounts & {
  ordersWithEmail: number;
  uniqueEmailAddresses: number;
};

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

function addOrder(counts: ShopperCounts, shopperKind: CustomerOrdersReportOrder["shopperKind"]) {
  if (shopperKind === "account") {
    counts.accountOrders += 1;
  } else if (shopperKind === "guest") {
    counts.guestOrders += 1;
  } else {
    counts.unclassifiedOrders += 1;
  }
  if (
    !Number.isSafeInteger(counts.accountOrders) ||
    !Number.isSafeInteger(counts.guestOrders) ||
    !Number.isSafeInteger(counts.unclassifiedOrders)
  ) {
    throw new CmsError("Customer order report totals exceed supported bounds.", "CONFLICT");
  }
}

export function buildCustomerOrdersReport(input: CustomerOrdersReportInput) {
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
    throw new CmsError("The customer order report date range is invalid.", "BAD_REQUEST");
  }

  const seenOrderIds = new Set<string>();
  const totals: ShopperCounts = { accountOrders: 0, guestOrders: 0, unclassifiedOrders: 0 };
  const daily = new Map<string, DailyShopperCounts>();
  const uniqueEmails = new Set<string>();
  const uniqueEmailsByDate = new Map<string, Set<string>>();
  let ordersWithEmail = 0;
  let ordersIncluded = 0;

  for (const order of input.orders) {
    if (seenOrderIds.has(order.orderId)) {
      throw new CmsError("Customer order report discovery returned a duplicate order.", "CONFLICT");
    }
    seenOrderIds.add(order.orderId);
    if (!(customerReportOrderStatuses as ReadonlyArray<string>).includes(order.status)) {
      continue;
    }
    const date = localDate(order.placedAt, input.timeZone);
    if (date < input.startDate || date > input.endDate) {
      continue;
    }

    ordersIncluded += 1;
    if (!Number.isSafeInteger(ordersIncluded)) {
      throw new CmsError("Customer order report totals exceed supported bounds.", "CONFLICT");
    }
    addOrder(totals, order.shopperKind);
    const normalizedEmail = z
      .email()
      .max(254)
      .safeParse(order.customerEmail?.trim())
      .data?.toLowerCase();
    if (normalizedEmail) {
      uniqueEmails.add(normalizedEmail);
      const emailsForDate = uniqueEmailsByDate.get(date) ?? new Set<string>();
      emailsForDate.add(normalizedEmail);
      uniqueEmailsByDate.set(date, emailsForDate);
      ordersWithEmail += 1;
      if (!Number.isSafeInteger(ordersWithEmail)) {
        throw new CmsError("Customer order report totals exceed supported bounds.", "CONFLICT");
      }
    }
    const counts = daily.get(date) ?? {
      accountOrders: 0,
      guestOrders: 0,
      unclassifiedOrders: 0,
      ordersWithEmail: 0,
      uniqueEmailAddresses: 0,
    };
    addOrder(counts, order.shopperKind);
    if (normalizedEmail) {
      counts.ordersWithEmail += 1;
      if (!Number.isSafeInteger(counts.ordersWithEmail)) {
        throw new CmsError("Customer order report totals exceed supported bounds.", "CONFLICT");
      }
    }
    daily.set(date, counts);
  }

  for (const [date, counts] of daily) {
    counts.uniqueEmailAddresses = uniqueEmailsByDate.get(date)?.size ?? 0;
  }

  return {
    startDate: input.startDate,
    endDate: input.endDate,
    timeZone: input.timeZone,
    dateBasis: "order_placement" as const,
    eligibleOrderStatuses: [...customerReportOrderStatuses],
    ordersIncluded,
    byShopperKind: totals,
    ordersWithEmail,
    uniqueEmailAddresses: uniqueEmails.size,
    byDate: [...daily.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([date, counts]) => ({ date, ...counts })),
    complete: totals.unclassifiedOrders === 0,
  };
}
