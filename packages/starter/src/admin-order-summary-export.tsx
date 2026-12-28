import { useEffect, useRef, useState } from "react";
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

async function readJob(id: string) {
  const response = await fetch(
    "/api/cms/v1/ops/tancommerceGetOrderCsvExportJob?" +
      new URLSearchParams({ input: JSON.stringify({ jobId: id }) }),
    { cache: "no-store", credentials: "same-origin" },
  );
  if (!response.ok) {
    throw new Error("Order export unavailable.");
  }
  const data: unknown = await response.json();
  return z
    .object({
      result: z.object({
        status: z.enum(["queued", "processing", "ready", "failed", "expired"]),
      }),
    })
    .parse(data).result.status;
}
export function AdminOrderSummaryExport({
  orderIds,
  filters = {},
  exportJob,
}: {
  orderIds: Array<string>;
  filters?: AdminOrderExportFilters;
  exportJob?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [jobId, setJobId] = useState<string | null>(exportJob ?? null);
  const [jobStatus, setJobStatus] = useState("");
  const requestId = useRef<{ key: string; id: string } | null>(null);
  useEffect(() => {
    if (!jobId) {
      return;
    }
    let active = true;
    void readJob(jobId).then(
      (status) => {
        if (active) {
          setJobStatus(status);
        }
      },
      () => {
        if (active) {
          setJobStatus("unavailable");
        }
      },
    );
    return () => {
      active = false;
    };
  }, [jobId]);

  async function queueExport(kind: "summaries" | "lines") {
    setBusy(true);
    setMessage("");
    try {
      const key = JSON.stringify({ kind, filters });
      const id = requestId.current?.key === key ? requestId.current.id : window.crypto.randomUUID();
      requestId.current = { key, id };
      const response = await fetch("/api/cms/v1/ops/tancommerceRequestOrderCsvExport", {
        method: "POST",
        headers: { "content-type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ requestId: id, kind, filters }),
      });
      if (!response.ok) {
        throw new Error("Order export unavailable.");
      }
      const data: unknown = await response.json();
      const result = z.object({ result: z.object({ jobId: z.uuid() }) }).parse(data).result;
      requestId.current = null;
      setJobId(result.jobId);
      setJobStatus("queued");
      const url = new URL(window.location.href);
      url.searchParams.set("exportJob", result.jobId);
      window.history.replaceState(null, "", url);
      setMessage(
        "Order export queued. The requesting staff account will receive an authenticated link by email.",
      );
    } catch {
      setMessage("Background order export is unavailable. No file was downloaded.");
    } finally {
      setBusy(false);
    }
  }
  async function refreshJob(download: boolean) {
    if (!jobId) {
      return;
    }
    setBusy(true);
    try {
      if (!download) {
        setJobStatus(await readJob(jobId));
        return;
      }
      const params = new URLSearchParams({ input: JSON.stringify({ jobId }) });
      const response = await fetch("/api/cms/v1/ops/tancommerceDownloadOrderCsvExport?" + params, {
        cache: "no-store",
      });
      if (!response.ok) {
        throw new Error("Order export unavailable.");
      }
      const data: unknown = await response.json();
      const { csv, fileName } = z
        .object({
          result: z.object({
            csv: z.string(),
            fileName: z.enum(["tancommerce-order-summaries.csv", "tancommerce-order-lines.csv"]),
          }),
        })
        .parse(data).result;
      downloadCsv(csv, fileName === "tancommerce-order-lines.csv" ? "lines" : "summaries");
      setMessage("Order CSV downloaded.");
    } catch {
      setMessage("Order export is unavailable. No file was downloaded.");
    } finally {
      setBusy(false);
    }
  }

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
      <button type="button" disabled={busy} onClick={() => void queueExport("summaries")}>
        Email matching order summaries
      </button>
      <button type="button" disabled={busy} onClick={() => void queueExport("lines")}>
        Email matching order lines
      </button>
      {jobId && (
        <div>
          <p role="status">Order export {jobStatus || "loading"}.</p>
          <button type="button" disabled={busy} onClick={() => void refreshJob(false)}>
            Refresh export status
          </button>
          {jobStatus === "ready" && (
            <button type="button" disabled={busy} onClick={() => void refreshJob(true)}>
              Download queued CSV
            </button>
          )}
        </div>
      )}
      <p className="text-sm text-muted-foreground">
        Matching exports support up to 5,000 orders. Customer details and costs are excluded.
      </p>
      {message && <p role="status">{message}</p>}
    </div>
  );
}
