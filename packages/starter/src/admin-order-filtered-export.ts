import { z } from "zod";

export type AdminOrderExportFilters = {
  status?: string;
  paymentStatus?: string;
  salesChannel?: string;
  placedFrom?: string;
  placedThrough?: string;
  currency?: string;
  minTotal?: string;
  maxTotal?: string;
  search?: string;
};

// Match the existing sales CSV row ceiling. Never offer a partial download.
export const ADMIN_ORDER_EXPORT_MAX_ROWS = 5000;
export const ADMIN_ORDER_LINE_EXPORT_MAX_ROWS = 50_000;

const pageSchema = z.object({
  result: z.object({
    items: z.array(z.object({ orderId: z.string().min(1) })).max(50),
    nextCursor: z.string().min(1).max(1024).nullable(),
  }),
});
const exportSchema = z.object({
  result: z.object({
    csv: z.string(),
    count: z.int().nonnegative(),
    rowCount: z.int().nonnegative().optional(),
  }),
});

/** Recheck staff access and per-order grants on every page and export request. */
export async function exportMatchingOrderSummaries(
  filters: AdminOrderExportFilters,
  kind: "summaries" | "lines" = "summaries",
) {
  const seenIds = new Set<string>();
  const seenCursors = new Set<string>();
  const rows: Array<string> = [];
  let header = "";
  let cursor: string | undefined;
  let pages = 0;
  let lineRows = 0;
  do {
    if (++pages > ADMIN_ORDER_EXPORT_MAX_ROWS / 50) {
      throw new Error("The export exceeds the supported row limit.");
    }
    const params = new URLSearchParams({
      input: JSON.stringify({ ...filters, cursor, limit: 50 }),
    });
    const response = await fetch("/api/cms/v1/ops/tancommerceListAdminOrders?" + params, {
      cache: "no-store",
      headers: { accept: "application/json" },
    });
    if (!response.ok) {
      throw new Error("Order discovery was denied or unavailable.");
    }
    const page = pageSchema.parse(await response.json()).result;
    const ids = page.items.map(({ orderId }) => orderId);
    if (ids.some((id) => seenIds.has(id)) || new Set(ids).size !== ids.length) {
      throw new Error("Order discovery returned duplicate orders.");
    }
    for (const id of ids) {
      seenIds.add(id);
    }
    if (seenIds.size > ADMIN_ORDER_EXPORT_MAX_ROWS) {
      throw new Error("The export exceeds the supported row limit.");
    }
    if (ids.length) {
      const operation =
        kind === "lines"
          ? "tancommerceExportAdminOrderLines"
          : "tancommerceExportAdminOrderSummaries";
      const exported = await fetch("/api/cms/v1/ops/" + operation, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        cache: "no-store",
        body: JSON.stringify({ orderIds: ids }),
      });
      if (!exported.ok) {
        throw new Error("Order export was denied or unavailable.");
      }
      const result = exportSchema.parse(await exported.json()).result;
      if (kind === "lines") {
        if (result.rowCount === undefined || result.rowCount < result.count) {
          throw new Error("The order export is incomplete.");
        }
        lineRows += result.rowCount;
        if (lineRows > ADMIN_ORDER_LINE_EXPORT_MAX_ROWS) {
          throw new Error("The export exceeds the supported row limit.");
        }
      }
      const separator = result.csv.indexOf("\r\n");
      if (result.count !== ids.length || separator < 0) {
        throw new Error("The order export is incomplete.");
      }
      const pageHeader = result.csv.slice(0, separator + 2);
      if (header && header !== pageHeader) {
        throw new Error("The order export format changed.");
      }
      header = pageHeader;
      rows.push(result.csv.slice(separator + 2));
    }
    if (page.nextCursor && (!ids.length || seenCursors.has(page.nextCursor))) {
      throw new Error("Order discovery did not advance.");
    }
    cursor = page.nextCursor ?? undefined;
    if (cursor) {
      seenCursors.add(cursor);
    }
  } while (cursor);
  return { csv: header + rows.join(""), count: seenIds.size };
}
