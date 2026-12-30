import { useState } from "react";
import { z } from "zod";
import { checkoutCommand } from "./checkout-client.ts";

const resultSchema = z.object({
  results: z.array(
    z.object({
      orderId: z.string(),
      requestId: z.uuid(),
      status: z.enum(["queued", "already_queued", "not_found", "ineligible", "unconfirmed"]),
    }),
  ),
});

type Request = { orderId: string; requestId: string };

export function AdminBulkOrderDetails({
  orders,
}: {
  orders: Array<{ orderId: string; orderNumber: string }>;
}) {
  const [selected, setSelected] = useState<Array<string>>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Array<Request>>([]);
  const [message, setMessage] = useState("");

  async function send() {
    if (busy || (!pending.length && (!confirmed || !selected.length))) {
      return;
    }
    const requests = pending.length
      ? pending
      : selected.map((orderId) => ({ orderId, requestId: crypto.randomUUID() }));
    setPending(requests);
    setBusy(true);
    try {
      const result = await checkoutCommand(
        "tancommerceBulkSendAdminOrderDetails",
        { requests, confirmSend: true },
        resultSchema,
      );
      if (
        result.results.length !== requests.length ||
        requests.some(
          (request) =>
            !result.results.some(
              (r) => r.orderId === request.orderId && r.requestId === request.requestId,
            ),
        )
      ) {
        throw new Error("Incomplete result.");
      }
      setMessage(
        result.results
          .map(
            ({ orderId, status }) =>
              `${orders.find((order) => order.orderId === orderId)?.orderNumber ?? orderId}: ${status.replaceAll("_", " ")}`,
          )
          .join(", "),
      );
      const retry = requests.filter(({ orderId }) =>
        result.results.some((r) => r.orderId === orderId && r.status === "unconfirmed"),
      );
      setPending(retry);
      setSelected(retry.map(({ orderId }) => orderId));
      setConfirmed(false);
    } catch {
      setMessage("The result is unconfirmed. Retry the same requests before sending again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Send order details in bulk">
      <h3>Send order details</h3>
      <p>Select up to 25 orders. Each copy goes to the email recorded on its order.</p>
      {orders.map(({ orderId, orderNumber }) => (
        <label key={orderId}>
          <input
            type="checkbox"
            checked={selected.includes(orderId)}
            disabled={
              busy || pending.length > 0 || (selected.length >= 25 && !selected.includes(orderId))
            }
            onChange={(event) => {
              setSelected(
                event.currentTarget.checked
                  ? [...selected, orderId]
                  : selected.filter((id) => id !== orderId),
              );
              setConfirmed(false);
            }}
          />
          {orderNumber}
        </label>
      ))}
      <label>
        <input
          type="checkbox"
          checked={confirmed}
          disabled={busy || pending.length > 0}
          onChange={(event) => setConfirmed(event.currentTarget.checked)}
        />{" "}
        Confirm sending order details
      </label>
      <button
        type="button"
        disabled={busy || (!pending.length && (!confirmed || !selected.length))}
        onClick={() => void send()}
      >
        {busy
          ? "Queuing…"
          : pending.length
            ? "Retry unconfirmed requests"
            : "Queue selected emails"}
      </button>
      {message && <p role="status">{message}</p>}
    </section>
  );
}
