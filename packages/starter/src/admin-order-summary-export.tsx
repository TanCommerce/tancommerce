import { useState } from "react";
import { z } from "zod";

export function AdminOrderSummaryExport({ orderIds }: { orderIds: Array<string> }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const download = (): void => {
    if (busy || !orderIds.length) {
      return;
    }
    setBusy(true);
    setMessage("");
    void (async () => {
      try {
        const response = await fetch("/api/cms/v1/ops/tancommerceExportAdminOrderSummaries", {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          cache: "no-store",
          body: JSON.stringify({ orderIds }),
        });
        if (!response.ok) {
          throw new Error("Export unavailable.");
        }
        const body: unknown = await response.json();
        const { csv, count } = z
          .object({
            result: z.object({ csv: z.string(), count: z.int().nonnegative() }),
          })
          .parse(body).result;
        const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = "tancommerce-order-summaries.csv";
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 0);
        setMessage(`Exported ${count} order summaries.`);
      } catch {
        setMessage("The order export was denied or unavailable. Refresh and try again.");
      } finally {
        setBusy(false);
      }
    })();
  };
  return (
    <div>
      <button type="button" onClick={download} disabled={busy || !orderIds.length}>
        {busy ? "Exporting orders…" : "Export current page"}
      </button>
      {message && <p role="status">{message}</p>}
    </div>
  );
}
