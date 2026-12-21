import { CmsError } from "@tanstack/cms-core";
import { z } from "zod";
import { storeCalendarDateRange } from "./sale-pricing.ts";

export type DownloadReportEvent = {
  eventId: string;
  orderId: string;
  productId: string;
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
  cursor?: string;
  limit?: number;
};

const eventSchema = z.object({
  eventId: z.string().min(1).max(128),
  orderId: z.string().min(1).max(256),
  productId: z.string().min(1).max(256),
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

  const offset = offsetFromCursor(input.cursor);
  const limit = input.limit ?? 50;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new CmsError("The download report page size is invalid.", "BAD_REQUEST");
  }

  const eventIds = new Set<string>();
  const daily = new Map<string, number>();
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
    const count = (daily.get(date) ?? 0) + 1;
    if (!Number.isSafeInteger(count)) {
      throw new CmsError("Download report totals exceed supported bounds.", "CONFLICT");
    }
    daily.set(date, count);
    matching.push(event);
  }

  matching.sort((left, right) => {
    const byTime = right.authorizedAt.localeCompare(left.authorizedAt);
    return byTime || left.eventId.localeCompare(right.eventId);
  });
  const items = matching.slice(offset, offset + limit);
  const nextCursor = offset + items.length < matching.length ? String(offset + items.length) : null;
  return {
    startDate: input.startDate,
    endDate: input.endDate,
    timeZone: input.timeZone,
    dateBasis: "download_authorization" as const,
    downloadAuthorizations: matching.length,
    byDate: [...daily.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([date, downloadAuthorizations]) => ({ date, downloadAuthorizations })),
    items,
    nextCursor,
  };
}
