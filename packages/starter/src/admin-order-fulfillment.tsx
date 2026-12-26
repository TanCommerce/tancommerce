import { useState, useSyncExternalStore } from "react";
import type { FormEvent } from "react";
import { z } from "zod";

const pendingSchema = z.object({
  orderId: z.string().min(1),
  requestId: z.uuid(),
  lines: z.array(z.object({ variantId: z.string().min(1), quantity: z.int().positive() })).min(1),
  tracking: z
    .object({
      carrier: z.string().min(1),
      number: z.string().min(1),
      url: z.url({ protocol: /^https$/ }).optional(),
    })
    .optional(),
});
type Pending = z.infer<typeof pendingSchema>;
type Record = Omit<Pending, "orderId"> & { voided?: { requestId: string } };

export function AdminOrderFulfillment(props: {
  orderId: string;
  userId?: string;
  items: Array<{ variantId: string; quantity: number; backorderedQuantity?: number }>;
  records?: Array<Record>;
  canRecord: boolean;
  canVoid?: boolean;
  onRecorded: () => Promise<void>;
}) {
  const key = props.userId
    ? `tancommerce:fulfillment:${encodeURIComponent(props.userId)}:${encodeURIComponent(props.orderId)}`
    : null;
  return <FulfillmentForm key={key ?? props.orderId} {...props} storageKey={key} />;
}

const subscribe = (listener: () => void) => {
  window.addEventListener("storage", listener);
  window.addEventListener("tancommerce-fulfillment-storage", listener);
  return () => {
    window.removeEventListener("storage", listener);
    window.removeEventListener("tancommerce-fulfillment-storage", listener);
  };
};

function FulfillmentForm(
  props: Parameters<typeof AdminOrderFulfillment>[0] & { storageKey: string | null },
) {
  const snapshot = useSyncExternalStore(
    subscribe,
    () => {
      if (!props.storageKey) {
        return false;
      }
      try {
        return sessionStorage.getItem(props.storageKey);
      } catch {
        return false;
      }
    },
    () => undefined,
  );
  let pending: Pending | null = null;
  let ready = snapshot !== undefined && snapshot !== false;
  if (typeof snapshot === "string") {
    try {
      pending = pendingSchema.parse(JSON.parse(snapshot));
      if (pending.orderId !== props.orderId) {
        throw new Error("Invalid order");
      }
    } catch {
      ready = false;
    }
  }
  const [variantId, setVariantId] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [carrier, setCarrier] = useState("");
  const [number, setNumber] = useState("");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  function writePending(value: Pending | null) {
    if (!props.storageKey) {
      throw new Error("Storage unavailable");
    }
    if (value) {
      sessionStorage.setItem(props.storageKey, JSON.stringify(value));
    } else {
      sessionStorage.removeItem(props.storageKey);
    }
    window.dispatchEvent(new Event("tancommerce-fulfillment-storage"));
  }
  const available = props.items.map((item) => ({
    ...item,
    available:
      item.quantity -
      (item.backorderedQuantity ?? 0) -
      (props.records ?? [])
        .filter((record) => !record.voided)
        .flatMap((record) => record.lines)
        .filter((line) => line.variantId === item.variantId)
        .reduce((sum, line) => sum + line.quantity, 0),
  }));
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || !props.storageKey || busy) {
      return;
    }
    let request: Pending;
    try {
      if (pending) {
        request = pending;
      } else {
        const tracking =
          carrier.trim() || number.trim() || url.trim()
            ? {
                carrier: carrier.trim(),
                number: number.trim(),
                ...(url.trim() ? { url: url.trim() } : null),
              }
            : undefined;
        request = pendingSchema.parse({
          orderId: props.orderId,
          requestId: crypto.randomUUID(),
          lines: [{ variantId, quantity: Number(quantity) }],
          ...(tracking ? { tracking } : null),
        });
        writePending(request);
      }
    } catch {
      setMessage(
        "Enter a valid quantity and complete HTTPS tracking details, and enable session storage.",
      );
      return;
    }
    setBusy(true);
    setMessage("Recording fulfillment.");
    try {
      const response = await fetch("/api/cms/v1/ops/tancommerceRecordAdminOrderFulfillment", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        cache: "no-store",
        body: JSON.stringify(request),
      });
      if (!response.ok) {
        const body: unknown = await response.json().catch(() => null);
        const rejected = z
          .object({
            error: z.object({
              code: z.literal("CONFLICT"),
              message: z.literal("Fulfillment quantity exceeds the available order quantity."),
            }),
          })
          .safeParse(body);
        if (response.status === 409 && rejected.success) {
          writePending(null);
          setMessage("The quantity was rejected. Refresh the order and check the quantities.");
          return;
        }
        throw new Error("Unconfirmed fulfillment");
      }
      const body: unknown = await response.json();
      z.object({ result: z.object({ status: z.literal("recorded") }) }).parse(body);
      writePending(null);
      setVariantId("");
      setQuantity("1");
      setCarrier("");
      setNumber("");
      setUrl("");
      setMessage("Fulfillment recorded.");
      await props
        .onRecorded()
        .catch(() => setMessage("Fulfillment recorded. Refresh to see the current order."));
    } catch {
      setMessage("The result is unconfirmed. Retry the same request to reconcile it.");
    } finally {
      setBusy(false);
    }
  }
  if (!props.canRecord && !props.records?.length && !pending) {
    return null;
  }
  return (
    <section aria-label="Order fulfillments">
      <h3>Fulfillments</h3>
      {!!props.records?.length && (
        <ul>
          {props.records.map((record) => (
            <li key={record.requestId}>
              {record.lines.map((line) => `${line.variantId} × ${line.quantity}`).join(", ")}
              {record.tracking ? ` · ${record.tracking.carrier} ${record.tracking.number}` : ""}
              {record.voided ? (
                " · Voided"
              ) : props.canVoid && props.userId ? (
                <VoidFulfillment
                  orderId={props.orderId}
                  userId={props.userId}
                  fulfillmentId={record.requestId}
                  onRecorded={props.onRecorded}
                />
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {(props.canRecord || pending) && (
        <form onSubmit={(event) => void submit(event)}>
          <label>
            Product variant
            <select
              value={variantId}
              required
              disabled={busy || !!pending}
              onChange={(event) => setVariantId(event.currentTarget.value)}
            >
              <option value="">Select a variant</option>
              {available
                .filter((item) => item.available > 0)
                .map((item) => (
                  <option key={item.variantId} value={item.variantId}>
                    {item.variantId} ({item.available} available)
                  </option>
                ))}
            </select>
          </label>
          <label>
            Quantity
            <input
              type="number"
              min="1"
              max={available.find((item) => item.variantId === variantId)?.available ?? 1}
              required
              value={quantity}
              disabled={busy || !!pending}
              onChange={(event) => setQuantity(event.currentTarget.value)}
            />
          </label>
          <label>
            Carrier (optional)
            <input
              value={carrier}
              maxLength={100}
              disabled={busy || !!pending}
              onChange={(event) => setCarrier(event.currentTarget.value)}
            />
          </label>
          <label>
            Tracking number (optional)
            <input
              value={number}
              maxLength={200}
              disabled={busy || !!pending}
              onChange={(event) => setNumber(event.currentTarget.value)}
            />
          </label>
          <label>
            HTTPS tracking URL (optional)
            <input
              type="url"
              value={url}
              maxLength={2048}
              disabled={busy || !!pending}
              onChange={(event) => setUrl(event.currentTarget.value)}
            />
          </label>
          <button type="submit" disabled={!ready || busy}>
            {pending ? "Retry same fulfillment" : "Record fulfillment"}
          </button>
        </form>
      )}
      <p role="status" aria-live="polite">
        {message}
      </p>
    </section>
  );
}

function VoidFulfillment(props: {
  orderId: string;
  userId: string;
  fulfillmentId: string;
  onRecorded: () => Promise<void>;
}) {
  const key = `tancommerce:fulfillment-void:${encodeURIComponent(props.userId)}:${encodeURIComponent(props.orderId)}:${props.fulfillmentId}`;
  const snapshot = useSyncExternalStore(
    subscribe,
    () => {
      try {
        return sessionStorage.getItem(key);
      } catch {
        return false;
      }
    },
    () => undefined,
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function submit() {
    if (busy || snapshot === false || snapshot === undefined) {
      return;
    }
    if (
      !snapshot &&
      !window.confirm("Void this local record? This will not cancel a carrier shipment.")
    ) {
      return;
    }
    try {
      const requestId = snapshot ? z.uuid().parse(snapshot) : crypto.randomUUID();
      sessionStorage.setItem(key, requestId);
      window.dispatchEvent(new Event("tancommerce-fulfillment-storage"));
      setBusy(true);
      const response = await fetch("/api/cms/v1/ops/tancommerceVoidAdminOrderFulfillment", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          orderId: props.orderId,
          fulfillmentId: props.fulfillmentId,
          requestId,
        }),
      });
      if (!response.ok) {
        throw new Error("Unconfirmed void");
      }
      const body: unknown = await response.json();
      z.object({ result: z.object({ status: z.literal("voided") }) }).parse(body);
      sessionStorage.removeItem(key);
      window.dispatchEvent(new Event("tancommerce-fulfillment-storage"));
      setMessage("Record voided.");
      await props.onRecorded().catch(() => setMessage("Record voided. Refresh the order."));
    } catch {
      setMessage("The void is unconfirmed. Retry the same request to reconcile it.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <span>
      {" "}
      <button
        type="button"
        disabled={busy || snapshot === false || snapshot === undefined}
        onClick={() => void submit()}
      >
        {snapshot ? "Retry void" : "Void local record"}
      </button>
      <span role="status">{message}</span>
    </span>
  );
}
