import { useState } from "react";
import { z } from "zod";
import { checkoutCommand } from "./checkout-client.ts";

export function AdminOrderDetailsEmail({ orderId }: { orderId: string }) {
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [requestId, setRequestId] = useState<string>();
  const [message, setMessage] = useState("");

  async function send() {
    if (!confirmed || busy) {
      return;
    }
    const id = requestId ?? crypto.randomUUID();
    setRequestId(id);
    setBusy(true);
    setMessage("");
    try {
      const result = await checkoutCommand(
        "tancommerceSendAdminOrderDetails",
        {
          orderId,
          requestId: id,
          confirmSend: true,
        },
        z.object({ status: z.enum(["queued", "already_queued"]) }),
      );
      setMessage(
        result.status === "queued"
          ? "Order details email queued."
          : "This email request was already queued.",
      );
      setConfirmed(false);
      setRequestId(undefined);
    } catch {
      setMessage("The request could not be confirmed. Retry to check the same request.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="order-details-email-heading">
      <h3 id="order-details-email-heading">Email order details</h3>
      <label>
        <input
          type="checkbox"
          checked={confirmed}
          disabled={busy}
          onChange={(event) => setConfirmed(event.currentTarget.checked)}
        />
        Send a copy to the recorded customer email.
      </label>
      <button type="button" disabled={!confirmed || busy} onClick={() => void send()}>
        {requestId && message ? "Retry email request" : "Queue order details email"}
      </button>
      {message && <p role="status">{message}</p>}
    </section>
  );
}
