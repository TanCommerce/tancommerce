import { CmsError } from "@tanstack/cms-core";
import { z } from "zod";
import { csvRow } from "./csv-utils.ts";
import { storeCalendarDateRange } from "./sale-pricing.ts";

export const DOWNLOAD_REPORT_CSV_MAX_ROWS = 5000;

export type DownloadReportSortBy = "date" | "productTitle";
export type DownloadReportSortDirection = "asc" | "desc";
export type DownloadReportFilterMatch = "all" | "any";

export type DownloadReportEvent = {
  eventId: string;
  orderId: string;
  orderNumber?: string;
  customerEmail?: string;
  productId: string;
  productTitle?: string;
  variantId: string;
  fileName: string;
  downloadNumber: number;
  authorizedAt: string;
};

export type DownloadReportInput = {
  events: ReadonlyArray<DownloadReportEvent>;
  startDate: string;
  endDate: string;
  timeZone: string;
  orderId?: string;
  orderNumber?: string;
  customerEmailSearch?: string;
  productSearch?: string;
  filterMatch?: DownloadReportFilterMatch;
  sortBy?: DownloadReportSortBy;
  direction?: DownloadReportSortDirection;
  cursor?: string;
  limit?: number;
};

const eventSchema = z.object({
  eventId: z.string().min(1).max(128),
  orderId: z.string().min(1).max(256),
  orderNumber: z.string().trim().min(1).max(256).optional(),
  customerEmail: z.email().max(254).optional(),
  productId: z.string().min(1).max(256),
  productTitle: z.string().trim().min(1).max(500).optional(),
  variantId: z.string().min(1).max(256),
  fileName: z.string().min(1).max(180),
  downloadNumber: z.int().min(1).max(100_000),
  authorizedAt: z.iso.datetime(),
});

function localDate(value: string, timeZone: string) {
  const instant = new Date(value);
  if (!Number.isFinite(instant.getTime())) {
    throw new CmsError("Download authorization time is unavailable for reporting.", "CONFLICT");
  }
  let parts: Array<Intl.DateTimeFormatPart>;
  try {
    parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(instant);
  } catch {
    throw new CmsError("The store time zone is unavailable for reporting.", "CONFLICT");
  }
  const values = new Map(parts.map(({ type, value: part }) => [type, part]));
  const year = values.get("year");
  const month = values.get("month");
  const day = values.get("day");
  if (!year || !month || !day) {
    throw new CmsError("Download authorization time is unavailable for reporting.", "CONFLICT");
  }
  return `${year}-${month}-${day}`;
}

function localHour(value: string, timeZone: string) {
  const instant = new Date(value);
  if (!Number.isFinite(instant.getTime())) {
    throw new CmsError("Download authorization time is unavailable for reporting.", "CONFLICT");
  }
  let parts: Array<Intl.DateTimeFormatPart>;
  try {
    parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      hour: "2-digit",
      hourCycle: "h23",
    }).formatToParts(instant);
  } catch {
    throw new CmsError("The store time zone is unavailable for reporting.", "CONFLICT");
  }
  const hour = Number(parts.find(({ type }) => type === "hour")?.value);
  if (!Number.isSafeInteger(hour) || hour < 0 || hour > 23) {
    throw new CmsError("Download authorization time is unavailable for reporting.", "CONFLICT");
  }
  return hour;
}

function offsetFromCursor(cursor: string | undefined) {
  if (cursor === undefined) {
    return 0;
  }
  if (!/^(0|[1-9]\d{0,14})$/.test(cursor)) {
    throw new CmsError("The download report cursor is invalid.", "BAD_REQUEST");
  }
  const offset = Number(cursor);
  if (!Number.isSafeInteger(offset)) {
    throw new CmsError("The download report cursor is invalid.", "BAD_REQUEST");
  }
  return offset;
}

function compareText(left: string, right: string) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareDownloadReportEvents(
  left: DownloadReportEvent,
  right: DownloadReportEvent,
  sortBy: DownloadReportSortBy,
  direction: DownloadReportSortDirection,
) {
  if (sortBy === "productTitle") {
    if (Boolean(left.productTitle) !== Boolean(right.productTitle)) {
      return left.productTitle ? -1 : 1;
    }
    if (left.productTitle && right.productTitle) {
      const byTitle = compareText(
        left.productTitle.toLowerCase(),
        right.productTitle.toLowerCase(),
      );
      if (byTitle) {
        return direction === "asc" ? byTitle : -byTitle;
      }
    }
    const byProductId = compareText(left.productId, right.productId);
    if (byProductId) {
      return byProductId;
    }
  }
  const byTime = compareText(left.authorizedAt, right.authorizedAt);
  if (byTime) {
    return sortBy === "date" && direction === "asc" ? byTime : -byTime;
  }
  return compareText(left.eventId, right.eventId);
}

function matchesDownloadReportFilters(
  event: DownloadReportEvent,
  input: {
    orderId?: string;
    normalizedOrderNumber?: string;
    normalizedCustomerEmailSearch?: string;
    normalizedProductSearch?: string;
    filterMatch: DownloadReportFilterMatch;
  },
) {
  const matches: Array<boolean> = [];
  if (input.orderId !== undefined) {
    matches.push(event.orderId === input.orderId);
  }
  if (input.normalizedOrderNumber) {
    matches.push(event.orderNumber?.toLowerCase() === input.normalizedOrderNumber);
  }
  if (input.normalizedCustomerEmailSearch) {
    matches.push(
      Boolean(event.customerEmail?.toLowerCase().includes(input.normalizedCustomerEmailSearch)),
    );
  }
  if (input.normalizedProductSearch) {
    matches.push(
      Boolean(event.productTitle?.toLowerCase().includes(input.normalizedProductSearch)),
    );
  }
  if (matches.length === 0) {
    return true;
  }
  return input.filterMatch === "any" ? matches.some(Boolean) : matches.every(Boolean);
}

/** Build a staff report from recorded download authorization events without exposing host assets. */
export function buildDownloadReport(input: DownloadReportInput) {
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
    throw new CmsError("The download report date range is invalid.", "BAD_REQUEST");
  }
  const productSearch = input.productSearch?.trim();
  if (input.productSearch !== undefined && (!productSearch || productSearch.length > 100)) {
    throw new CmsError("The download report product search is invalid.", "BAD_REQUEST");
  }
  const normalizedProductSearch = productSearch?.toLowerCase();
  const orderNumber = input.orderNumber?.trim();
  if (input.orderNumber !== undefined && (!orderNumber || orderNumber.length > 256)) {
    throw new CmsError("The download report order number is invalid.", "BAD_REQUEST");
  }
  const normalizedOrderNumber = orderNumber?.toLowerCase();
  const customerEmailSearch = input.customerEmailSearch?.trim();
  if (
    input.customerEmailSearch !== undefined &&
    (!customerEmailSearch || customerEmailSearch.length > 254)
  ) {
    throw new CmsError("The download report customer email search is invalid.", "BAD_REQUEST");
  }
  const normalizedCustomerEmailSearch = customerEmailSearch?.toLowerCase();
  if (
    input.orderId !== undefined &&
    (!input.orderId.trim() || input.orderId !== input.orderId.trim() || input.orderId.length > 256)
  ) {
    throw new CmsError("The download report order ID is invalid.", "BAD_REQUEST");
  }
  const filterMatch = input.filterMatch ?? "all";
  if (filterMatch !== "all" && filterMatch !== "any") {
    throw new CmsError("The download report filter matching mode is invalid.", "BAD_REQUEST");
  }
  const sortBy = input.sortBy ?? "date";
  const direction = input.direction ?? "desc";
  if (!["date", "productTitle"].includes(sortBy) || !["asc", "desc"].includes(direction)) {
    throw new CmsError("The download report sort is invalid.", "BAD_REQUEST");
  }

  const offset = offsetFromCursor(input.cursor);
  const limit = input.limit ?? 50;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new CmsError("The download report page size is invalid.", "BAD_REQUEST");
  }

  const eventIds = new Set<string>();
  const daily = new Map<string, number>();
  const hourly = new Map<number, number>();
  const matching: Array<DownloadReportEvent> = [];
  for (const rawEvent of input.events) {
    const parsed = eventSchema.safeParse(rawEvent);
    if (!parsed.success) {
      throw new CmsError("Download report data is malformed.", "CONFLICT");
    }
    const event = parsed.data;
    if (eventIds.has(event.eventId)) {
      throw new CmsError("Download report discovery returned a duplicate event.", "CONFLICT");
    }
    eventIds.add(event.eventId);
    const date = localDate(event.authorizedAt, input.timeZone);
    if (date < input.startDate || date > input.endDate) {
      continue;
    }
    if (
      !matchesDownloadReportFilters(event, {
        orderId: input.orderId,
        normalizedOrderNumber,
        normalizedCustomerEmailSearch,
        normalizedProductSearch,
        filterMatch,
      })
    ) {
      continue;
    }
    const count = (daily.get(date) ?? 0) + 1;
    if (!Number.isSafeInteger(count)) {
      throw new CmsError("Download report totals exceed supported bounds.", "CONFLICT");
    }
    daily.set(date, count);
    if (input.startDate === input.endDate) {
      const hour = localHour(event.authorizedAt, input.timeZone);
      const hourCount = (hourly.get(hour) ?? 0) + 1;
      if (!Number.isSafeInteger(hourCount)) {
        throw new CmsError("Download report totals exceed supported bounds.", "CONFLICT");
      }
      hourly.set(hour, hourCount);
    }
    matching.push(event);
  }

  matching.sort((left, right) => compareDownloadReportEvents(left, right, sortBy, direction));
  const items = matching.slice(offset, offset + limit);
  const nextCursor = offset + items.length < matching.length ? String(offset + items.length) : null;
  return {
    startDate: input.startDate,
    endDate: input.endDate,
    timeZone: input.timeZone,
    ...(input.orderId ? { orderId: input.orderId } : null),
    ...(orderNumber ? { orderNumber } : null),
    ...(customerEmailSearch ? { customerEmailSearch } : null),
    ...(productSearch ? { productSearch } : null),
    filterMatch,
    sortBy,
    direction,
    dateBasis: "download_authorization" as const,
    downloadAuthorizations: matching.length,
    byDate: [...daily.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([date, downloadAuthorizations]) => ({ date, downloadAuthorizations })),
    ...(input.startDate === input.endDate
      ? {
          byHour: [...hourly.entries()]
            .sort(([left], [right]) => left - right)
            .map(([hour, downloadAuthorizations]) => ({ hour, downloadAuthorizations })),
        }
      : null),
    items: items.map(
      ({ orderNumber: _orderNumber, customerEmail: _customerEmail, ...item }) => item,
    ),
    nextCursor,
  };
}

export type DownloadReportCsvExport =
  | {
      status: "ready";
      csv: string;
      fileName: string;
      rowCount: number;
      timeZone: string;
      orderId?: string;
      orderNumber?: string;
      customerEmailSearch?: string;
      productSearch?: string;
      filterMatch: DownloadReportFilterMatch;
      sortBy: DownloadReportSortBy;
      direction: DownloadReportSortDirection;
    }
  | {
      status: "limit_exceeded";
      rowCount: number;
      rowLimit: number;
      orderId?: string;
      orderNumber?: string;
      customerEmailSearch?: string;
      productSearch?: string;
      filterMatch: DownloadReportFilterMatch;
      sortBy: DownloadReportSortBy;
      direction: DownloadReportSortDirection;
    };

/** Serialize every matching event with injection-safe fields and an explicit synchronous row cap. */
export function buildDownloadReportCsvExport(input: {
  events: ReadonlyArray<DownloadReportEvent>;
  startDate: string;
  endDate: string;
  timeZone: string;
  orderId?: string;
  orderNumber?: string;
  customerEmailSearch?: string;
  productSearch?: string;
  filterMatch?: DownloadReportFilterMatch;
  sortBy?: DownloadReportSortBy;
  direction?: DownloadReportSortDirection;
}): DownloadReportCsvExport {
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
    throw new CmsError("The download report date range is invalid.", "BAD_REQUEST");
  }
  const productSearch = input.productSearch?.trim();
  if (input.productSearch !== undefined && (!productSearch || productSearch.length > 100)) {
    throw new CmsError("The download report product search is invalid.", "BAD_REQUEST");
  }
  const normalizedProductSearch = productSearch?.toLowerCase();
  const orderNumber = input.orderNumber?.trim();
  if (input.orderNumber !== undefined && (!orderNumber || orderNumber.length > 256)) {
    throw new CmsError("The download report order number is invalid.", "BAD_REQUEST");
  }
  const normalizedOrderNumber = orderNumber?.toLowerCase();
  const customerEmailSearch = input.customerEmailSearch?.trim();
  if (
    input.customerEmailSearch !== undefined &&
    (!customerEmailSearch || customerEmailSearch.length > 254)
  ) {
    throw new CmsError("The download report customer email search is invalid.", "BAD_REQUEST");
  }
  const normalizedCustomerEmailSearch = customerEmailSearch?.toLowerCase();
  if (
    input.orderId !== undefined &&
    (!input.orderId.trim() || input.orderId !== input.orderId.trim() || input.orderId.length > 256)
  ) {
    throw new CmsError("The download report order ID is invalid.", "BAD_REQUEST");
  }
  const filterMatch = input.filterMatch ?? "all";
  if (filterMatch !== "all" && filterMatch !== "any") {
    throw new CmsError("The download report filter matching mode is invalid.", "BAD_REQUEST");
  }
  const sortBy = input.sortBy ?? "date";
  const direction = input.direction ?? "desc";
  if (!["date", "productTitle"].includes(sortBy) || !["asc", "desc"].includes(direction)) {
    throw new CmsError("The download report sort is invalid.", "BAD_REQUEST");
  }
  const sortByValue = sortBy === "productTitle" ? "product_title" : "date";

  const eventIds = new Set<string>();
  const matching = input.events.flatMap((rawEvent) => {
    const parsed = eventSchema.safeParse(rawEvent);
    if (!parsed.success) {
      throw new CmsError("Download report data is malformed.", "CONFLICT");
    }
    if (eventIds.has(parsed.data.eventId)) {
      throw new CmsError("Download report discovery returned a duplicate event.", "CONFLICT");
    }
    eventIds.add(parsed.data.eventId);
    const date = localDate(parsed.data.authorizedAt, input.timeZone);
    return date >= input.startDate &&
      date <= input.endDate &&
      matchesDownloadReportFilters(parsed.data, {
        orderId: input.orderId,
        normalizedOrderNumber,
        normalizedCustomerEmailSearch,
        normalizedProductSearch,
        filterMatch,
      })
      ? [{ event: parsed.data, date }]
      : [];
  });
  matching.sort((left, right) =>
    compareDownloadReportEvents(left.event, right.event, sortBy, direction),
  );
  if (matching.length > DOWNLOAD_REPORT_CSV_MAX_ROWS) {
    return {
      status: "limit_exceeded",
      rowCount: matching.length,
      rowLimit: DOWNLOAD_REPORT_CSV_MAX_ROWS,
      ...(input.orderId ? { orderId: input.orderId } : null),
      ...(orderNumber ? { orderNumber } : null),
      ...(customerEmailSearch ? { customerEmailSearch } : null),
      ...(productSearch ? { productSearch } : null),
      filterMatch,
      sortBy,
      direction,
    };
  }

  const lines = [
    csvRow([
      "record_type",
      "start_date",
      "end_date",
      "time_zone",
      "date_basis",
      "product_search",
      "order_id_filter",
      "filter_match",
      "sort_by",
      "sort_direction",
      "authorized_at_utc",
      "store_date",
      "product_title",
      "product_id",
      "variant_id",
      "file_name",
      "order_id",
      "download_number",
      "order_number_filter",
      "customer_email_filter",
    ]),
    csvRow([
      "report",
      input.startDate,
      input.endDate,
      input.timeZone,
      "download_authorization",
      productSearch,
      input.orderId,
      filterMatch,
      sortByValue,
      direction,
      ...Array.from({ length: 8 }, () => null),
      orderNumber,
      customerEmailSearch,
    ]),
    ...matching.map(({ event, date }) =>
      csvRow([
        "download",
        input.startDate,
        input.endDate,
        input.timeZone,
        "download_authorization",
        productSearch,
        input.orderId,
        filterMatch,
        sortByValue,
        direction,
        event.authorizedAt,
        date,
        event.productTitle,
        event.productId,
        event.variantId,
        event.fileName,
        event.orderId,
        event.downloadNumber,
        orderNumber,
        customerEmailSearch,
      ]),
    ),
  ];
  return {
    status: "ready",
    csv: `${lines.join("\r\n")}\r\n`,
    fileName: `tancommerce-downloads-${input.startDate}-${input.endDate}.csv`,
    rowCount: matching.length,
    timeZone: input.timeZone,
    ...(input.orderId ? { orderId: input.orderId } : null),
    ...(orderNumber ? { orderNumber } : null),
    ...(customerEmailSearch ? { customerEmailSearch } : null),
    ...(productSearch ? { productSearch } : null),
    filterMatch,
    sortBy,
    direction,
  };
}
