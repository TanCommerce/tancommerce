import { hasPermission } from "@tanstack/cms-core";
import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod";
import { privateHeaders } from "../checkout-client.ts";
import "../admin-commerce.css";

const methodSchema = z.enum(["bank_transfer", "cheque", "cod"]);
const bankAccountSchema = z.object({
  accountName: z.string(),
  accountNumber: z.string(),
  bankName: z.string(),
  sortCode: z.string().optional(),
  iban: z.string().optional(),
  bic: z.string().optional(),
});
const settingsSchema = z.object({
  enabled: z.boolean(),
  title: z.string(),
  description: z.string(),
  instructions: z.string(),
  allowedShippingMethodIds: z.array(z.string()),
  bankAccounts: z.array(bankAccountSchema).optional(),
  allowVirtualOrders: z.boolean().optional(),
  revision: z.number().int().nonnegative(),
});
const settingsResultSchema = z.object({ method: methodSchema, settings: settingsSchema });
const offlineOrderSchema = z.object({
  orderId: z.string(),
  status: z.string(),
  paymentStatus: z.string(),
  amount: z.number().int().positive(),
  currency: z.string().length(3),
  offlinePayment: z.object({
    method: methodSchema,
    title: z.string(),
    description: z.string(),
    instructions: z.string(),
    bankAccounts: z.array(bankAccountSchema).optional(),
    dueAmount: z.number().int().positive(),
    currency: z.string().length(3),
  }),
  receipt: z
    .object({
      outcome: z.enum(["cleared", "collected"]),
      amount: z.number().int().positive(),
      currency: z.string().length(3),
      recordedAt: z.string(),
      actorId: z.string().optional(),
    })
    .nullable(),
});

type Method = z.infer<typeof methodSchema>;
type BankAccount = z.infer<typeof bankAccountSchema>;

const methodLabels: Record<Method, string> = {
  bank_transfer: "Direct bank transfer",
  cheque: "Cheque",
  cod: "Cash on delivery",
};

async function callOperation<T>(
  name: string,
  input: object,
  resultSchema: z.ZodType<T>,
  method: "GET" | "POST" = "GET",
) {
  const url = new URL("/api/cms/v1/ops/" + name, window.location.origin);
  const headers = new Headers({ accept: "application/json" });
  const init: RequestInit = { method, headers, cache: "no-store" };
  if (method === "GET") {
    url.searchParams.set("input", JSON.stringify(input));
  } else {
    headers.set("content-type", "application/json");
    init.body = JSON.stringify(input);
  }
  const response = await fetch(url, init);
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = z.object({ error: z.object({ message: z.string() }) }).safeParse(body).data
      ?.error.message;
    throw new Error(message ?? "Offline payment operation was denied or unavailable.");
  }
  return z.object({ result: resultSchema }).parse(body).result;
}

export const Route = createFileRoute("/admin/offline-payments")({
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Offline payments · Admin" }] }),
  component: OfflinePayments,
});

function OfflinePayments() {
  const { session } = Route.useRouteContext();
  const canManage =
    hasPermission(session, "content.write") &&
    !session.agent &&
    !session.scope?.apiKeyId &&
    !session.scope?.collections;
  const canRecord = canManage && hasPermission(session, "content.publish");
  const [method, setMethod] = useState<Method>("bank_transfer");
  const [enabled, setEnabled] = useState(false);
  const [title, setTitle] = useState(methodLabels.bank_transfer);
  const [description, setDescription] = useState("");
  const [instructions, setInstructions] = useState("");
  const [shippingIds, setShippingIds] = useState("");
  const [allowVirtualOrders, setAllowVirtualOrders] = useState(false);
  const [bankAccounts, setBankAccounts] = useState<Array<BankAccount>>([]);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState("");
  const [orderId, setOrderId] = useState("");
  const [order, setOrder] = useState<z.infer<typeof offlineOrderSchema>>();
  const [observedAmount, setObservedAmount] = useState("");
  const [confirmCancellation, setConfirmCancellation] = useState(false);
  const [bulkIds, setBulkIds] = useState("");
  const [confirmBulkCancellation, setConfirmBulkCancellation] = useState(false);
  const [bulkResults, setBulkResults] = useState<Array<{ orderId: string; status: string }>>([]);
  const parsedBulkIds = bulkIds.split(/\s+/).filter(Boolean);
  const validBulkIds =
    parsedBulkIds.length > 0 &&
    parsedBulkIds.length <= 25 &&
    new Set(parsedBulkIds).size === parsedBulkIds.length &&
    parsedBulkIds.every((id) => /^checkout-[a-f0-9]{64}$/.test(id));

  async function cancelBulkOrders(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canRecord || busy || !validBulkIds || !confirmBulkCancellation) {
      return;
    }
    setBusy(true);
    setBulkResults([]);
    setMessage("");
    try {
      const result = await callOperation(
        "tancommerceBulkCancelUnpaidOfflineOrders",
        { orderIds: parsedBulkIds, confirmNoFundsReceived: true },
        z.object({
          results: z.array(
            z.object({
              orderId: z.string(),
              status: z.enum(["cancelled", "not_found", "ineligible", "unconfirmed"]),
            }),
          ),
        }),
        "POST",
      );
      setBulkResults(result.results);
      setMessage("Bulk cancellation finished. Review each order result before retrying.");
    } catch (error) {
      setMessage(
        (error instanceof Error ? error.message + " " : "") +
          "Cancellation results are unavailable. Check each order before retrying.",
      );
    } finally {
      setConfirmBulkCancellation(false);
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!canManage) {
      return;
    }
    let active = true;
    void callOperation("tancommerceGetOfflinePaymentSettings", { method }, settingsResultSchema)
      .then(({ settings }) => {
        if (!active) {
          return;
        }
        setEnabled(settings.enabled);
        setTitle(settings.title);
        setDescription(settings.description);
        setInstructions(settings.instructions);
        setShippingIds(settings.allowedShippingMethodIds.join("\n"));
        setAllowVirtualOrders(settings.allowVirtualOrders ?? false);
        setBankAccounts(settings.bankAccounts ?? []);
        setRevision(settings.revision);
      })
      .catch(() => {
        if (active) {
          setMessage("Payment settings could not be loaded. Check your CMS staff access.");
        }
      })
      .finally(() => {
        if (active) {
          setBusy(false);
        }
      });
    return () => {
      active = false;
    };
  }, [canManage, method]);

  function updateBankAccount(index: number, key: keyof BankAccount, value: string) {
    setBankAccounts((current) =>
      current.map((account, accountIndex) =>
        accountIndex === index ? { ...account, [key]: value } : account,
      ),
    );
  }

  function selectMethod(value: string) {
    const parsed = methodSchema.safeParse(value);
    if (!parsed.success) {
      return;
    }
    setBusy(true);
    setMessage("");
    setOrder(undefined);
    setObservedAmount("");
    setMethod(parsed.data);
  }

  async function saveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage("Saving payment settings.");
    const allowedShippingMethodIds = shippingIds
      .split(/\r?\n/)
      .map((value) => value.trim())
      .filter(Boolean);
    const methodSettings = {
      enabled,
      title,
      description,
      instructions,
      allowedShippingMethodIds,
      expectedRevision: revision,
      ...(method === "bank_transfer" ? { bankAccounts } : null),
      ...(method === "cod" ? { allowVirtualOrders } : null),
    };
    try {
      const saved = await callOperation(
        "tancommerceSaveOfflinePaymentSettings",
        { method, settings: methodSettings },
        settingsResultSchema,
        "POST",
      );
      setRevision(saved.settings.revision);
      setMessage(`${methodLabels[method]} settings saved.`);
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Payment settings were not saved. Reload and try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function lookupOrder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const knownOrderId = orderId.trim();
    if (!knownOrderId) {
      setMessage("Enter an order ID supplied by the host order surface.");
      return;
    }
    setBusy(true);
    setOrder(undefined);
    setObservedAmount("");
    setConfirmCancellation(false);
    setMessage("Loading the known order.");
    try {
      const result = await callOperation(
        "tancommerceGetOfflinePaymentOrderForStaff",
        { orderId: knownOrderId },
        offlineOrderSchema,
      );
      setOrder(result);
      setMessage("Offline order loaded.");
    } catch {
      setMessage("The order could not be read. Verify the ID and your CMS staff access.");
    } finally {
      setBusy(false);
    }
  }

  async function cancelOrder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!order || !canRecord || !confirmCancellation) {
      return;
    }
    setBusy(true);
    try {
      await callOperation(
        "tancommerceCancelUnpaidOfflineOrder",
        {
          orderId: order.orderId,
          confirmNoFundsReceived: true,
        },
        z.object({ status: z.literal("cancelled") }),
        "POST",
      );
      const updated = await callOperation(
        "tancommerceGetOfflinePaymentOrderForStaff",
        {
          orderId: order.orderId,
        },
        offlineOrderSchema,
      );
      setOrder(updated);
      setConfirmCancellation(false);
      setMessage("Order cancelled and allocated stock restored.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The order could not be cancelled.");
    } finally {
      setBusy(false);
    }
  }

  async function recordReceipt(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!order || !canRecord) {
      return;
    }
    const amount = Number(observedAmount);
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      setMessage("Enter the full amount observed in the order currency.");
      return;
    }
    setBusy(true);
    setMessage("Recording the observed payment.");
    try {
      await callOperation(
        order.offlinePayment.method === "cod"
          ? "tancommerceRecordCodCollection"
          : "tancommerceRecordOfflineReceipt",
        {
          orderId: order.orderId,
          requestId: crypto.randomUUID(),
          amount,
          currency: order.currency,
        },
        z.object({ status: z.literal("paid") }),
        "POST",
      );
      const updated = await callOperation(
        "tancommerceGetOfflinePaymentOrderForStaff",
        { orderId: order.orderId },
        offlineOrderSchema,
      );
      setOrder(updated);
      setObservedAmount("");
      setMessage(
        order.offlinePayment.method === "cod"
          ? "Cash collection recorded. The order is paid."
          : "Receipt recorded. The order is paid.",
      );
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "The payment observation could not be recorded.",
      );
    } finally {
      setBusy(false);
    }
  }

  const content = (
    <div className="cms-commerce-admin">
      <h1>Offline payments</h1>
      <p>
        Configure built-in payment instructions and record an out-of-band payment only after a staff
        member has checked the funds or collected the cash. The host&apos;s authorized order surface
        supplies order IDs.
      </p>
      {canManage ? (
        <section aria-labelledby="offline-payment-settings-heading">
          <h2 id="offline-payment-settings-heading">Payment method settings</h2>
          <label htmlFor="offline-payment-method">Payment method</label>
          <select
            id="offline-payment-method"
            name="method"
            value={method}
            disabled={busy}
            onChange={(event) => selectMethod(event.currentTarget.value)}
          >
            {methodSchema.options.map((option) => (
              <option key={option} value={option}>
                {methodLabels[option]}
              </option>
            ))}
          </select>
          <form onSubmit={(event) => void saveSettings(event)}>
            <label>
              <input
                name="enabled"
                type="checkbox"
                checked={enabled}
                disabled={busy}
                onChange={(event) => setEnabled(event.currentTarget.checked)}
              />
              Enable this method
            </label>
            <label htmlFor="offline-payment-title">Customer-facing title</label>
            <input
              id="offline-payment-title"
              name="title"
              required
              maxLength={100}
              value={title}
              disabled={busy}
              onChange={(event) => setTitle(event.currentTarget.value)}
            />
            <label htmlFor="offline-payment-description">Customer-facing description</label>
            <textarea
              id="offline-payment-description"
              name="description"
              maxLength={500}
              rows={3}
              value={description}
              disabled={busy}
              onChange={(event) => setDescription(event.currentTarget.value)}
            />
            <label htmlFor="offline-payment-instructions">Payment instructions</label>
            <textarea
              id="offline-payment-instructions"
              name="instructions"
              maxLength={5000}
              rows={5}
              value={instructions}
              disabled={busy}
              onChange={(event) => setInstructions(event.currentTarget.value)}
            />
            <label htmlFor="offline-payment-shipping-methods">Allowed shipping method IDs</label>
            <textarea
              id="offline-payment-shipping-methods"
              name="allowedShippingMethodIds"
              rows={3}
              value={shippingIds}
              disabled={busy}
              aria-describedby="offline-payment-shipping-help"
              onChange={(event) => setShippingIds(event.currentTarget.value)}
            />
            <p id="offline-payment-shipping-help">
              Enter one method ID per line. Leave empty to allow all compatible methods.
            </p>
            {method === "bank_transfer" && (
              <fieldset>
                <legend>Bank accounts shown to the order owner</legend>
                {bankAccounts.map((account, index) => (
                  <fieldset key={index}>
                    <legend>Bank account {index + 1}</legend>
                    {(
                      [
                        ["accountName", "Account name"],
                        ["accountNumber", "Account number"],
                        ["bankName", "Bank name"],
                        ["sortCode", "Sort code"],
                        ["iban", "IBAN"],
                        ["bic", "BIC"],
                      ] as const
                    ).map(([key, label]) => {
                      const id = `offline-bank-${index}-${key}`;
                      return (
                        <div key={key}>
                          <label htmlFor={id}>{label}</label>
                          <input
                            id={id}
                            name={`bankAccounts.${index}.${key}`}
                            value={account[key] ?? ""}
                            disabled={busy}
                            onChange={(event) =>
                              updateBankAccount(index, key, event.currentTarget.value)
                            }
                          />
                        </div>
                      );
                    })}
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={`Remove bank account ${index + 1}`}
                      onClick={() =>
                        setBankAccounts((current) => current.filter((_, row) => row !== index))
                      }
                    >
                      Remove account
                    </button>
                  </fieldset>
                ))}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    setBankAccounts((current) => [
                      ...current,
                      { accountName: "", accountNumber: "", bankName: "" },
                    ])
                  }
                >
                  Add bank account
                </button>
              </fieldset>
            )}
            {method === "cod" && (
              <label>
                <input
                  name="allowVirtualOrders"
                  type="checkbox"
                  checked={allowVirtualOrders}
                  disabled={busy}
                  onChange={(event) => setAllowVirtualOrders(event.currentTarget.checked)}
                />
                Allow virtual orders
              </label>
            )}
            <button type="submit" disabled={busy}>
              {busy ? "Saving…" : "Save payment settings"}
            </button>
          </form>
        </section>
      ) : (
        <p>Offline payment settings require CMS content-write permission.</p>
      )}
      {canManage && (
        <section aria-labelledby="offline-payment-order-heading">
          <h2 id="offline-payment-order-heading">Read a known offline order</h2>
          <p>
            Paste an order ID from the host&apos;s authorized order screen. This starter does not
            provide a general order queue.
          </p>
          <form onSubmit={(event) => void lookupOrder(event)}>
            <label htmlFor="offline-payment-order-id">Known order ID</label>
            <input
              id="offline-payment-order-id"
              name="orderId"
              required
              value={orderId}
              disabled={busy}
              onChange={(event) => setOrderId(event.currentTarget.value)}
            />
            <button type="submit" disabled={busy}>
              {busy ? "Loading…" : "Look up order"}
            </button>
          </form>
          {order && (
            <div aria-label="Offline order details">
              <h3>Order {order.orderId}</h3>
              <dl>
                <dt>Method</dt>
                <dd>{order.offlinePayment.title}</dd>
                <dt>Payment state</dt>
                <dd>{order.paymentStatus}</dd>
                <dt>Order state</dt>
                <dd>{order.status}</dd>
                <dt>Amount due</dt>
                <dd>
                  {order.offlinePayment.dueAmount} {order.offlinePayment.currency}
                </dd>
                <dt>Instructions</dt>
                <dd>{order.offlinePayment.instructions}</dd>
              </dl>
              {order.offlinePayment.method === "bank_transfer" && (
                <div aria-label="Order bank accounts">
                  <h4>Order bank accounts</h4>
                  {order.offlinePayment.bankAccounts?.map((account, index) => (
                    <dl key={`${account.bankName}-${index}`}>
                      <dt>Bank</dt>
                      <dd>{account.bankName}</dd>
                      <dt>Account name</dt>
                      <dd>{account.accountName}</dd>
                      <dt>Account number</dt>
                      <dd>{account.accountNumber}</dd>
                      {account.sortCode && (
                        <>
                          <dt>Sort code</dt>
                          <dd>{account.sortCode}</dd>
                        </>
                      )}
                      {account.iban && (
                        <>
                          <dt>IBAN</dt>
                          <dd>{account.iban}</dd>
                        </>
                      )}
                      {account.bic && (
                        <>
                          <dt>BIC</dt>
                          <dd>{account.bic}</dd>
                        </>
                      )}
                    </dl>
                  ))}
                </div>
              )}
              {order.receipt && (
                <p>
                  {order.receipt.outcome} recorded at {order.receipt.recordedAt}
                  {order.receipt.actorId ? ` by ${order.receipt.actorId}` : ""}.
                </p>
              )}
              {canRecord &&
                order.paymentStatus === "unpaid" &&
                ["on-hold", "processing"].includes(order.status) && (
                  <form onSubmit={(event) => void recordReceipt(event)}>
                    <label htmlFor="offline-observed-amount">
                      Full amount observed in minor units
                    </label>
                    <input
                      id="offline-observed-amount"
                      name="amount"
                      type="number"
                      min="1"
                      step="1"
                      required
                      value={observedAmount}
                      disabled={busy}
                      onChange={(event) => setObservedAmount(event.currentTarget.value)}
                    />
                    <p>
                      Expected currency is {order.currency}. Enter only the amount actually cleared
                      or collected.
                    </p>
                    <button type="submit" disabled={busy}>
                      {busy
                        ? "Recording…"
                        : order.offlinePayment.method === "cod"
                          ? "Record cash collection"
                          : "Record cleared receipt"}
                    </button>
                  </form>
                )}
              {canRecord &&
                order.paymentStatus === "unpaid" &&
                order.status === "on-hold" &&
                order.offlinePayment.method !== "cod" && (
                  <form onSubmit={(event) => void cancelOrder(event)}>
                    <label>
                      <input
                        type="checkbox"
                        checked={confirmCancellation}
                        required
                        disabled={busy}
                        onChange={(event) => setConfirmCancellation(event.currentTarget.checked)}
                      />
                      I verified that no funds were received and the order has not been fulfilled.
                    </label>
                    <button type="submit" disabled={busy || !confirmCancellation}>
                      Cancel unpaid order
                    </button>
                  </form>
                )}
              {canManage && !canRecord && order.paymentStatus === "unpaid" && (
                <p>Recording a payment requires CMS publish permission.</p>
              )}
            </div>
          )}
        </section>
      )}
      {canRecord && (
        <section aria-labelledby="offline-bulk-cancellation-title">
          <h2 id="offline-bulk-cancellation-title">Cancel unpaid offline orders</h2>
          <form onSubmit={(event) => void cancelBulkOrders(event)}>
            <label htmlFor="offline-bulk-order-ids">Order IDs, one per line (up to 25)</label>
            <textarea
              id="offline-bulk-order-ids"
              value={bulkIds}
              disabled={busy}
              onChange={(event) => {
                setBulkIds(event.currentTarget.value);
                setConfirmBulkCancellation(false);
                setBulkResults([]);
              }}
              required
            />
            <label>
              <input
                type="checkbox"
                checked={confirmBulkCancellation}
                disabled={busy || !validBulkIds}
                required
                onChange={(event) => setConfirmBulkCancellation(event.currentTarget.checked)}
              />
              I verified that no funds were received and none of these orders has been fulfilled.
            </label>
            <button type="submit" disabled={busy || !validBulkIds || !confirmBulkCancellation}>
              Cancel selected unpaid orders
            </button>
          </form>
          {bulkResults.length > 0 && (
            <ul aria-label="Bulk cancellation results">
              {bulkResults.map(({ orderId, status }) => (
                <li key={orderId}>
                  {orderId} · {status}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      <p role="status" aria-live="polite">
        {message}
      </p>
    </div>
  );
  return canManage ? <AdminShell>{content}</AdminShell> : <main>{content}</main>;
}
