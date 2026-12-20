import { createFileRoute, useRouter } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { hasPermission } from "@tanstack/cms-core";
import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod";
import { formatMoney } from "tancommerce/money";
import { AdminDataTable } from "../admin-data-table.tsx";
import { cmsCheckoutRequest } from "../checkout-host.ts";
import { privateHeaders } from "../checkout-client.ts";
import "../admin-commerce.css";

const orderStatuses = [
  "pending",
  "on-hold",
  "processing",
  "paid",
  "fulfilled",
  "cancelled",
  "refunded",
  "partially_refunded",
] as const;
const paymentStatuses = [
  "unpaid",
  "authorized",
  "paid",
  "no_payment_required",
  "failed",
  "refunded",
  "partially_refunded",
] as const;
const searchSchema = z.object({
  status: z.enum(orderStatuses).optional(),
  q: z.string().max(100).optional(),
  reportStartDate: z.iso.date().optional(),
  reportEndDate: z.iso.date().optional(),
  cursor: z.string().min(1).max(1024).optional(),
  notesCursor: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z#[a-f0-9]{64}$/)
    .optional(),
  customerNotesCursor: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z#[a-f0-9]{64}$/)
    .optional(),
  orderId: z.string().min(1).max(256).optional(),
});
const orderSummary = z.object({
  orderId: z.string(),
  orderNumber: z.string(),
  status: z.enum(orderStatuses),
  paymentStatus: z.enum(paymentStatuses),
  fulfillmentStatus: z.enum(["ready", "exception"]),
  amount: z.int().nonnegative(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  itemCount: z.int().nonnegative(),
});
const orderDetail = orderSummary.extend({
  customerEmail: z.email().optional(),
  items: z.array(
    z.object({
      variantId: z.string(),
      quantity: z.int().positive(),
      backorderedQuantity: z.int().positive().optional(),
      unitAmount: z.int().nonnegative(),
    }),
  ),
});
const orderPage = z.object({ items: z.array(orderSummary), nextCursor: z.string().nullable() });
const orderStatusReport = z.object({
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  timeZone: z.string(),
  orderCount: z.int().nonnegative(),
  byStatus: z.array(z.object({ status: z.enum(orderStatuses), count: z.int().nonnegative() })),
  byPaymentStatus: z.array(
    z.object({ paymentStatus: z.enum(paymentStatuses), count: z.int().nonnegative() }),
  ),
});
const fulfillmentResult = z.object({ status: z.enum(["fulfilled", "already_fulfilled"]) });
const orderNote = z.object({
  noteId: z.string().regex(/^[a-f0-9]{64}$/),
  orderId: z.string(),
  authorId: z.string(),
  note: z.string(),
  createdAt: z.iso.datetime(),
});
const orderNotePage = z.object({ items: z.array(orderNote), nextCursor: z.string().nullable() });
const addOrderNoteResult = z.object({
  status: z.enum(["added", "already_added"]),
  note: orderNote,
});
const customerOrderNote = z.object({
  noteId: z.string().regex(/^[a-f0-9]{64}$/),
  orderId: z.string(),
  authorId: z.string(),
  note: z.string(),
  createdAt: z.iso.datetime(),
});
const customerOrderNotePage = z.object({
  items: z.array(customerOrderNote),
  nextCursor: z.string().nullable(),
});
const addCustomerOrderNoteResult = z.object({
  status: z.enum(["queued", "already_queued"]),
  note: customerOrderNote,
});

async function loadOrderStatusReport(request: Request, startDate?: string, endDate?: string) {
  if (!startDate && !endDate) {
    return { report: null, reportUnavailable: false };
  }
  if (!startDate || !endDate) {
    return { report: null, reportUnavailable: true };
  }
  try {
    const response = await cmsCheckoutRequest(request, "tancommerceGetOrderStatusReport", {
      startDate,
      endDate,
    });
    if (!response.ok) {
      return { report: null, reportUnavailable: true };
    }
    const body: unknown = await response.json();
    const parsed = z.object({ result: orderStatusReport }).safeParse(body);
    return parsed.success
      ? { report: parsed.data.result, reportUnavailable: false }
      : { report: null, reportUnavailable: true };
  } catch {
    return { report: null, reportUnavailable: true };
  }
}

async function completeAdminOrder(orderId: string) {
  const response = await fetch("/api/cms/v1/ops/tancommerceMarkAdminOrderFulfilled", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    cache: "no-store",
    body: JSON.stringify({ orderId }),
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error("Order completion was denied or unavailable.");
  }
  return z.object({ result: fulfillmentResult }).parse(body).result;
}

async function addAdminOrderNote(orderId: string, requestId: string, note: string) {
  const response = await fetch("/api/cms/v1/ops/tancommerceAddAdminOrderNote", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    cache: "no-store",
    body: JSON.stringify({ orderId, requestId, note }),
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error("The internal order note was denied or unavailable.");
  }
  return z.object({ result: addOrderNoteResult }).parse(body).result;
}

async function addAdminCustomerOrderNote(orderId: string, requestId: string, note: string) {
  const response = await fetch("/api/cms/v1/ops/tancommerceAddAdminCustomerOrderNote", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    cache: "no-store",
    body: JSON.stringify({ orderId, requestId, note }),
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error("The customer order note was denied or unavailable.");
  }
  return z.object({ result: addCustomerOrderNoteResult }).parse(body).result;
}

const load = createServerFn({ method: "GET" })
  .validator(searchSchema)
  .handler(async ({ data }) => {
    const reporting = await loadOrderStatusReport(
      getRequest(),
      data.reportStartDate,
      data.reportEndDate,
    );
    const listResponse = await cmsCheckoutRequest(getRequest(), "tancommerceListAdminOrders", {
      status: data.status,
      search: data.q?.trim() || undefined,
      cursor: data.cursor,
      limit: 25,
    });
    if (!listResponse.ok) {
      return null;
    }
    const listBody: unknown = await listResponse.json();
    const parsedPage = z.object({ result: orderPage }).safeParse(listBody);
    if (!parsedPage.success) {
      return null;
    }
    if (!data.orderId) {
      return {
        page: parsedPage.data.result,
        detail: null,
        detailUnavailable: false,
        notes: null,
        notesUnavailable: false,
        customerNotes: null,
        customerNotesUnavailable: false,
        ...reporting,
      };
    }
    const detailResponse = await cmsCheckoutRequest(getRequest(), "tancommerceGetAdminOrder", {
      orderId: data.orderId,
    });
    if (!detailResponse.ok) {
      return {
        page: parsedPage.data.result,
        detail: null,
        detailUnavailable: true,
        notes: null,
        notesUnavailable: false,
        customerNotes: null,
        customerNotesUnavailable: false,
        ...reporting,
      };
    }
    const detailBody: unknown = await detailResponse.json();
    const parsedDetail = z.object({ result: orderDetail }).safeParse(detailBody);
    if (!parsedDetail.success) {
      return {
        page: parsedPage.data.result,
        detail: null,
        detailUnavailable: true,
        notes: null,
        notesUnavailable: false,
        customerNotes: null,
        customerNotesUnavailable: false,
        ...reporting,
      };
    }
    const notesResponse = await cmsCheckoutRequest(getRequest(), "tancommerceListAdminOrderNotes", {
      orderId: data.orderId,
      cursor: data.notesCursor,
      limit: 50,
    });
    const notesBody: unknown = notesResponse.ok
      ? await notesResponse.json().catch(() => null)
      : null;
    const parsedNotes = z.object({ result: orderNotePage }).safeParse(notesBody);
    const customerNotesResponse = await cmsCheckoutRequest(
      getRequest(),
      "tancommerceListAdminCustomerOrderNotes",
      { orderId: data.orderId, cursor: data.customerNotesCursor, limit: 50 },
    );
    const customerNotesBody: unknown = customerNotesResponse.ok
      ? await customerNotesResponse.json().catch(() => null)
      : null;
    const parsedCustomerNotes = z
      .object({ result: customerOrderNotePage })
      .safeParse(customerNotesBody);
    return {
      page: parsedPage.data.result,
      detail: parsedDetail.data.result,
      detailUnavailable: false,
      notes: parsedNotes.success ? parsedNotes.data.result : null,
      notesUnavailable: !parsedNotes.success,
      customerNotes: parsedCustomerNotes.success ? parsedCustomerNotes.data.result : null,
      customerNotesUnavailable: !parsedCustomerNotes.success,
      ...reporting,
    };
  });

export const Route = createFileRoute("/admin/orders")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => load({ data: deps }),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Orders · Admin" }] }),
  component: AdminOrders,
});

function AdminOrders() {
  const result = Route.useLoaderData();
  const search = Route.useSearch();
  const { session } = Route.useRouteContext();
  const router = useRouter();
  const [completionBusy, setCompletionBusy] = useState(false);
  const [completionMessage, setCompletionMessage] = useState("");
  const [noteText, setNoteText] = useState("");
  const [noteBusy, setNoteBusy] = useState(false);
  const [noteMessage, setNoteMessage] = useState("");
  const noteRequest = useRef<{ text: string; id: string } | null>(null);
  const [customerNoteText, setCustomerNoteText] = useState("");
  const [customerNoteBusy, setCustomerNoteBusy] = useState(false);
  const [customerNoteMessage, setCustomerNoteMessage] = useState("");
  const customerNoteRequest = useRef<{ text: string; id: string } | null>(null);
  const canRead = hasPermission(session, "content.read");
  const canCompleteOrders = hasPermission(session, "content.publish");
  const handleAddOrderNote = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!result?.detail || !noteText.trim()) {
      return;
    }
    const text = noteText.trim();
    const prior = noteRequest.current;
    const requestId = prior?.text === text ? prior.id : crypto.randomUUID();
    noteRequest.current = { text, id: requestId };
    setNoteBusy(true);
    setNoteMessage("Adding internal note.");
    void addAdminOrderNote(result.detail.orderId, requestId, text)
      .then((outcome) => {
        setNoteText("");
        noteRequest.current = null;
        setNoteMessage(
          outcome.status === "added" ? "Internal note added." : "Internal note was already saved.",
        );
        return router.invalidate().catch(() => {
          setNoteMessage("Internal note saved. Refresh to verify the current order history.");
        });
      })
      .catch(() => {
        setNoteMessage("The internal note could not be saved. Verify the order and staff access.");
      })
      .finally(() => setNoteBusy(false));
  };
  const handleAddCustomerOrderNote = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!result?.detail || !customerNoteText.trim()) {
      return;
    }
    const text = customerNoteText.trim();
    const prior = customerNoteRequest.current;
    const requestId = prior?.text === text ? prior.id : crypto.randomUUID();
    customerNoteRequest.current = { text, id: requestId };
    setCustomerNoteBusy(true);
    setCustomerNoteMessage("Saving customer note and queueing notification.");
    void addAdminCustomerOrderNote(result.detail.orderId, requestId, text)
      .then((outcome) => {
        setCustomerNoteText("");
        customerNoteRequest.current = null;
        setCustomerNoteMessage(
          outcome.status === "queued"
            ? "Customer note saved. Notification queued."
            : "Customer note was already saved. Notification may still be pending.",
        );
        return router.invalidate().catch(() => {
          setCustomerNoteMessage("Customer note saved. Notification queued. Refresh to verify it.");
        });
      })
      .catch(() => {
        setCustomerNoteMessage(
          "The customer note could not be saved. Verify the order, staff access, and mail setup.",
        );
      })
      .finally(() => setCustomerNoteBusy(false));
  };
  const handleCompleteOrder = (orderId: string): void => {
    setCompletionBusy(true);
    setCompletionMessage("Completing order.");
    void completeAdminOrder(orderId)
      .then((outcome) => {
        setCompletionMessage(
          outcome.status === "fulfilled"
            ? "Order marked fulfilled."
            : "Order was already fulfilled.",
        );
        return router.invalidate().catch(() => {
          setCompletionMessage("Order marked fulfilled. Refresh to verify its current state.");
        });
      })
      .catch(() => {
        setCompletionMessage(
          "The order could not be fulfilled. Verify payment, fulfillment, and staff access.",
        );
      })
      .finally(() => setCompletionBusy(false));
  };
  const orderLink = (item: z.infer<typeof orderSummary>) => {
    const params = new URLSearchParams();
    if (search.status) {
      params.set("status", search.status);
    }
    if (search.q) {
      params.set("q", search.q);
    }
    if (search.reportStartDate) {
      params.set("reportStartDate", search.reportStartDate);
    }
    if (search.reportEndDate) {
      params.set("reportEndDate", search.reportEndDate);
    }
    params.set("orderId", item.orderId);
    return "?" + params.toString();
  };
  const backToOrdersLink = () => {
    const params = new URLSearchParams();
    if (search.status) {
      params.set("status", search.status);
    }
    if (search.q) {
      params.set("q", search.q);
    }
    if (search.reportStartDate) {
      params.set("reportStartDate", search.reportStartDate);
    }
    if (search.reportEndDate) {
      params.set("reportEndDate", search.reportEndDate);
    }
    return "?" + params.toString();
  };

  const content = (
    <div className="cms-commerce-admin">
      <h1>Orders</h1>
      {!canRead ? (
        <p role="status">Order administration requires an authorized CMS staff session.</p>
      ) : result === null ? (
        <p role="status">Order administration is unavailable for this account.</p>
      ) : (
        <>
          <form method="get" aria-label="Filter orders">
            {search.reportStartDate && (
              <input type="hidden" name="reportStartDate" value={search.reportStartDate} />
            )}
            {search.reportEndDate && (
              <input type="hidden" name="reportEndDate" value={search.reportEndDate} />
            )}
            <label>
              Search orders
              <input name="q" type="search" maxLength={100} defaultValue={search.q ?? ""} />
            </label>
            <label>
              Order status
              <select name="status" defaultValue={search.status ?? ""}>
                <option value="">All statuses</option>
                {orderStatuses.map((status) => (
                  <option key={status} value={status}>
                    {status}
                  </option>
                ))}
              </select>
            </label>
            <button type="submit">Filter orders</button>
          </form>
          <section aria-labelledby="order-status-report-title">
            <h2 id="order-status-report-title">Order status report</h2>
            <p>
              Counts use the store time zone and current order and payment statuses. Legacy orders
              without a trusted placement time are unavailable for date reports.
            </p>
            <form method="get" aria-label="Order status report">
              {search.status && <input type="hidden" name="status" value={search.status} />}
              {search.q && <input type="hidden" name="q" value={search.q} />}
              <label>
                Start date
                <input
                  name="reportStartDate"
                  type="date"
                  required
                  defaultValue={search.reportStartDate ?? ""}
                />
              </label>
              <label>
                End date
                <input
                  name="reportEndDate"
                  type="date"
                  required
                  defaultValue={search.reportEndDate ?? ""}
                />
              </label>
              <button type="submit">Run report</button>
            </form>
            {result.reportUnavailable ? (
              <p role="status">The order status report is unavailable for these dates.</p>
            ) : result.report ? (
              <div aria-label="Order status report results">
                <p>
                  {result.report.orderCount} orders from {result.report.startDate} through{" "}
                  {result.report.endDate} ({result.report.timeZone})
                </p>
                <ul aria-label="Orders by status">
                  {result.report.byStatus.map(({ status, count }) => (
                    <li key={status}>
                      {status}: {count}
                    </li>
                  ))}
                </ul>
                <ul aria-label="Orders by payment status">
                  {result.report.byPaymentStatus.map(({ paymentStatus, count }) => (
                    <li key={paymentStatus}>
                      {paymentStatus}: {count}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </section>
          {result.page.items.length ? (
            <AdminDataTable
              caption="Authorized store orders"
              rows={result.page.items}
              getRowId={(item) => item.orderId}
              columns={[
                {
                  id: "order",
                  label: "Order",
                  render: (item) => <a href={orderLink(item)}>{item.orderNumber}</a>,
                },
                { id: "status", label: "Status", render: (item) => item.status },
                { id: "payment", label: "Payment", render: (item) => item.paymentStatus },
                {
                  id: "fulfillment",
                  label: "Fulfillment",
                  render: (item) => item.fulfillmentStatus,
                },
                {
                  id: "total",
                  label: "Total",
                  render: (item) => formatMoney({ amount: item.amount, currency: item.currency }),
                },
                { id: "items", label: "Items", render: (item) => item.itemCount },
              ]}
            />
          ) : (
            <p>There are no orders in this page.</p>
          )}
          {result.page.nextCursor && (
            <a
              href={
                "?" +
                new URLSearchParams({
                  ...(search.status ? { status: search.status } : null),
                  ...(search.q ? { q: search.q } : null),
                  ...(search.reportStartDate ? { reportStartDate: search.reportStartDate } : null),
                  ...(search.reportEndDate ? { reportEndDate: search.reportEndDate } : null),
                  cursor: result.page.nextCursor,
                })
              }
            >
              Next page
            </a>
          )}
          {result.detailUnavailable && <p role="status">This order is unavailable.</p>}
          {result.detail && (
            <section aria-labelledby="order-detail-title">
              <h2 id="order-detail-title">Order {result.detail.orderNumber}</h2>
              {result.detail.customerEmail && <p>Customer {result.detail.customerEmail}</p>}
              <p>
                {result.detail.status} · {result.detail.paymentStatus} ·{" "}
                {result.detail.fulfillmentStatus}
              </p>
              <p>
                Total{" "}
                {formatMoney({ amount: result.detail.amount, currency: result.detail.currency })}
              </p>
              <ul aria-label={`Items in order ${result.detail.orderNumber}`}>
                {result.detail.items.map((item, index) => (
                  <li key={`${item.variantId}-${index}`}>
                    {item.variantId}: {item.quantity} ×{" "}
                    {formatMoney({ amount: item.unitAmount, currency: result.detail.currency })}
                    {item.backorderedQuantity
                      ? ` · ${item.backorderedQuantity} on backorder`
                      : null}
                  </li>
                ))}
              </ul>
              <section aria-labelledby="order-notes-title">
                <h3 id="order-notes-title">Internal notes</h3>
                <p>Visible to authorized staff only. These notes are not sent to the customer.</p>
                {result.notesUnavailable ? (
                  <p role="status">Order notes are unavailable for this order.</p>
                ) : result.notes?.items.length ? (
                  <ol aria-label="Internal order notes">
                    {result.notes.items.map((note) => (
                      <li key={note.noteId}>
                        <p>{note.note}</p>
                        <p>
                          <span>Staff {note.authorId}</span> ·{" "}
                          <time dateTime={note.createdAt}>{note.createdAt}</time>
                        </p>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p>No internal notes have been added.</p>
                )}
                {result.notes?.nextCursor && (
                  <a
                    href={
                      "?" +
                      new URLSearchParams({
                        ...(search.status ? { status: search.status } : null),
                        ...(search.q ? { q: search.q } : null),
                        ...(search.reportStartDate
                          ? { reportStartDate: search.reportStartDate }
                          : null),
                        ...(search.reportEndDate ? { reportEndDate: search.reportEndDate } : null),
                        ...(search.orderId ? { orderId: search.orderId } : null),
                        notesCursor: result.notes.nextCursor,
                      })
                    }
                  >
                    Older notes
                  </a>
                )}
                <section aria-labelledby="customer-order-notes-title">
                  <h3 id="customer-order-notes-title">Customer-visible notes</h3>
                  <p>
                    These notes appear in the shopper&apos;s order history. Saving a note queues an
                    email notification. Delivery can be retried and is not confirmed by this screen.
                  </p>
                  {result.customerNotesUnavailable ? (
                    <p role="status">Customer notes are unavailable for this order.</p>
                  ) : result.customerNotes?.items.length ? (
                    <ol aria-label="Customer-visible order notes">
                      {result.customerNotes.items.map((note) => (
                        <li key={note.noteId}>
                          <p>{note.note}</p>
                          <p>
                            <span>Staff {note.authorId}</span> ·{" "}
                            <time dateTime={note.createdAt}>{note.createdAt}</time>
                          </p>
                        </li>
                      ))}
                    </ol>
                  ) : (
                    <p>No customer-visible notes have been added.</p>
                  )}
                  {result.customerNotes?.nextCursor && (
                    <a
                      href={
                        "?" +
                        new URLSearchParams({
                          ...(search.status ? { status: search.status } : null),
                          ...(search.q ? { q: search.q } : null),
                          ...(search.reportStartDate
                            ? { reportStartDate: search.reportStartDate }
                            : null),
                          ...(search.reportEndDate
                            ? { reportEndDate: search.reportEndDate }
                            : null),
                          ...(search.orderId ? { orderId: search.orderId } : null),
                          customerNotesCursor: result.customerNotes.nextCursor,
                        })
                      }
                    >
                      Older customer notes
                    </a>
                  )}
                  {canCompleteOrders && (
                    <form onSubmit={handleAddCustomerOrderNote}>
                      <label htmlFor="admin-customer-order-note">Add a customer-visible note</label>
                      <textarea
                        id="admin-customer-order-note"
                        name="customerNote"
                        maxLength={5000}
                        required
                        value={customerNoteText}
                        onChange={(event) => setCustomerNoteText(event.currentTarget.value)}
                      />
                      <button type="submit" disabled={customerNoteBusy || !customerNoteText.trim()}>
                        {customerNoteBusy ? "Saving customer note…" : "Add customer note"}
                      </button>
                      <p role="status" aria-live="polite">
                        {customerNoteMessage}
                      </p>
                    </form>
                  )}
                </section>
                {canCompleteOrders && (
                  <form onSubmit={handleAddOrderNote}>
                    <label htmlFor="admin-order-note">Add an internal note</label>
                    <textarea
                      id="admin-order-note"
                      name="note"
                      maxLength={5000}
                      required
                      value={noteText}
                      onChange={(event) => setNoteText(event.currentTarget.value)}
                    />
                    <button type="submit" disabled={noteBusy || !noteText.trim()}>
                      {noteBusy ? "Adding note…" : "Add internal note"}
                    </button>
                    <p role="status" aria-live="polite">
                      {noteMessage}
                    </p>
                  </form>
                )}
              </section>
              {canCompleteOrders &&
              (result.detail.status === "processing" || result.detail.status === "paid") &&
              (result.detail.paymentStatus === "paid" ||
                result.detail.paymentStatus === "no_payment_required") &&
              result.detail.fulfillmentStatus === "ready" ? (
                <button
                  type="button"
                  disabled={completionBusy}
                  onClick={() => {
                    if (result.detail) {
                      handleCompleteOrder(result.detail.orderId);
                    }
                  }}
                >
                  {completionBusy ? "Completing order…" : "Mark order fulfilled"}
                </button>
              ) : null}
              <p role="status" aria-live="polite">
                {completionMessage}
              </p>
            </section>
          )}
          {search.orderId && (
            <p>
              <a href={backToOrdersLink()}>Back to orders</a>
            </p>
          )}
        </>
      )}
    </div>
  );
  return canRead ? <AdminShell>{content}</AdminShell> : <main>{content}</main>;
}
