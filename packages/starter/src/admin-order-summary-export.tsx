import { useState } from "react";
import { z } from "zod";
import { exportMatchingOrderSummaries } from "./admin-order-filtered-export.ts";
import type { AdminOrderExportFilters } from "./admin-order-filtered-export.ts";

function downloadCsv(csv: string, kind: "summaries" | "lines") {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `tancommerce-order-${kind}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function AdminOrderSummaryExport({
  orderIds,
  filters = {},
}: {
  orderIds: Array<string>;
  filters?: AdminOrderExportFilters;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function download(matching: boolean, kind: "summaries" | "lines" = "summaries") {
    if (busy || !orderIds.length) {
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      let csv: string;
      let count: number;
      if (matching) {
        ({ csv, count } = await exportMatchingOrderSummaries(filters, kind));
      } else {
        const operation =
          kind === "lines"
            ? "tancommerceExportAdminOrderLines"
            : "tancommerceExportAdminOrderSummaries";
        const response = await fetch("/api/cms/v1/ops/" + operation, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          cache: "no-store",
          body: JSON.stringify({ orderIds }),
        });
        if (!response.ok) {
          throw new Error("Export unavailable.");
        }
        const body: unknown = await response.json();
        ({ csv, count } = z
          .object({
            result: z.object({ csv: z.string(), count: z.int().nonnegative() }),
          })
          .parse(body).result);
      }
      if (!count) {
        setMessage("No matching orders were found.");
        return;
      }
      downloadCsv(csv, kind);
      setMessage(
        kind === "lines"
          ? `Exported lines for ${count} orders.`
          : `Exported ${count} order summaries.`,
      );
    } catch {
      setMessage(
        "The order export was denied, exceeded the limit, or became unavailable. No file was downloaded.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      <button
        type="button"
        onClick={() => void download(false)}
        disabled={busy || !orderIds.length}
      >
        {busy ? "Exporting orders…" : "Export current page"}
      </button>
      <button type="button" onClick={() => void download(true)} disabled={busy || !orderIds.length}>
        Export matching orders
      </button>
      <button
        type="button"
        onClick={() => void download(false, "lines")}
        disabled={busy || !orderIds.length}
      >
        Export current page lines
      </button>
      <button
        type="button"
        onClick={() => void download(true, "lines")}
        disabled={busy || !orderIds.length}
      >
        Export matching order lines
      </button>
      <p className="text-sm text-muted-foreground">
        Matching exports support up to 5,000 orders. Customer details and costs are excluded.
      </p>
      {message && <p role="status">{message}</p>}
    </div>
  );
}
