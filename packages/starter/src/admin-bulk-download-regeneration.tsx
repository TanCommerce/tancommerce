import { useState } from "react";
import { z } from "zod";
import { checkoutCommand } from "./checkout-client.ts";

const resultSchema = z.object({
  results: z
    .array(
      z.object({
        orderId: z.string(),
        status: z.enum(["regenerated", "not_found", "ineligible", "unconfirmed"]),
      }),
    )
    .max(25),
});

export function AdminBulkDownloadRegeneration({
  orders,
}: {
  orders: ReadonlyArray<{ orderId: string; orderNumber: string }>;
}) {
  const [selected, setSelected] = useState<Array<string>>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [results, setResults] = useState<z.infer<typeof resultSchema>["results"]>([]);
  const active = selected.filter((id) => orders.some((order) => order.orderId === id));
  async function regenerate() {
    if (!confirmed || busy || !active.length) {
      return;
    }
    setBusy(true);
    setMessage("");
    setResults([]);
    try {
      const result = await checkoutCommand(
        "tancommerceBulkRegenerateAdminDownloadPermissions",
        { orderIds: active, confirmReplace: true },
        resultSchema,
      );
      setResults(result.results);
      setSelected([]);
      setConfirmed(false);
    } catch {
      setMessage("The result could not be confirmed. Refresh the orders before retrying.");
    } finally {
      setBusy(false);
    }
  }
  if (!orders.length) {
    return null;
  }
  return (
    <details>
      <summary>Bulk regenerate download permissions</summary>
      <p>Select up to 25 orders on this page. Current product files replace prior permissions.</p>
      {orders.map((order) => (
        <label key={order.orderId}>
          <input
            type="checkbox"
            checked={active.includes(order.orderId)}
            disabled={busy || (active.length >= 25 && !active.includes(order.orderId))}
            onChange={(event) => {
              setConfirmed(false);
              setSelected(
                event.currentTarget.checked
                  ? [...active, order.orderId]
                  : active.filter((id) => id !== order.orderId),
              );
            }}
          />
          {order.orderNumber}
        </label>
      ))}
      <label>
        <input
          type="checkbox"
          checked={confirmed}
          disabled={busy}
          onChange={(event) => setConfirmed(event.currentTarget.checked)}
        />
        Confirm replacement. Existing usage and revocations are retained.
      </label>
      <button
        type="button"
        disabled={busy || !confirmed || !active.length}
        onClick={() => void regenerate()}
      >
        Regenerate selected permissions
      </button>
      {results.map((result) => (
        <p key={result.orderId}>
          {result.orderId} · {result.status.replaceAll("_", " ")}
        </p>
      ))}
      {message && <p role="status">{message}</p>}
    </details>
  );
}
