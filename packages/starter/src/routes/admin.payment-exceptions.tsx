import { hasPermission } from "@tanstack/cms-core";
import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { useState } from "react";
import { z } from "zod";
import { AdminDataTable } from "../admin-data-table.tsx";
import { cmsCheckoutRequest } from "../checkout-host.ts";
import { privateHeaders } from "../checkout-client.ts";
import "../admin-commerce.css";

const searchSchema = z.object({ cursor: z.string().min(1).max(1024).optional() });
const timestampSchema = z.int().min(1).max(8_640_000_000_000_000);
const paymentExceptionSchema = z.object({
  orderId: z.string().regex(/^checkout-[a-f0-9]{64}$/),
  provider: z.string().min(1),
  kind: z.string().min(1),
  status: z.enum(["open", "resolved"]),
  createdAt: timestampSchema,
  resolvedAt: timestampSchema.optional(),
  acknowledgement: z.object({ actor: z.string().min(1), at: timestampSchema }).optional(),
  notification: z.enum(["not_configured", "pending", "delivered", "failed"]),
});
const pageSchema = z.object({
  items: z.array(paymentExceptionSchema),
  nextCursor: z.string().min(1).max(1024).nullable(),
});
type PaymentException = z.infer<typeof paymentExceptionSchema>;

async function loadPaymentExceptions(request: Request, cursor?: string) {
  try {
    const response = await cmsCheckoutRequest(request, "tancommerceListPaymentExceptions", {
      ...(cursor ? { cursor } : null),
      limit: 25,
    });
    if (!response.ok) {
      return null;
    }
    const body: unknown = await response.json();
    const parsed = z.object({ result: pageSchema }).safeParse(body);
    return parsed.success ? parsed.data.result : null;
  } catch {
    return null;
  }
}

const load = createServerFn({ method: "GET" })
  .validator(searchSchema)
  .handler(async ({ data }) => loadPaymentExceptions(getRequest(), data.cursor));

function nextPageHref(cursor: string) {
  const params = new URLSearchParams({ cursor });
  return `/admin/payment-exceptions?${params}`;
}

function exceptionLabel(kind: string) {
  return kind === "paid_stock_unavailable" ? "Paid order could not be fulfilled" : kind;
}

function paymentExceptionTimestamp(value: number) {
  return new Date(value).toISOString();
}

export const Route = createFileRoute("/admin/payment-exceptions")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => load({ data: deps }),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Payment exceptions · Admin" }] }),
  component: PaymentExceptionsScreen,
});

function PaymentExceptionsScreen() {
  const page = Route.useLoaderData();
  const search = Route.useSearch();
  const { session } = Route.useRouteContext();
  const canRead = hasPermission(session, "content.read");
  const canAcknowledge =
    canRead &&
    hasPermission(session, "content.publish") &&
    !session.agent &&
    !session.scope?.apiKeyId &&
    (!session.scope?.collections || session.scope.collections.includes("order"));
  const [acknowledged, setAcknowledged] = useState<Record<string, PaymentException>>({});
  const [busyOrderId, setBusyOrderId] = useState<string>();
  const [message, setMessage] = useState("");

  async function acknowledge(orderId: string) {
    setBusyOrderId(orderId);
    setMessage("Recording acknowledgement.");
    try {
      const response = await fetch("/api/cms/v1/ops/tancommerceAcknowledgePaymentException", {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ orderId }),
      });
      const body: unknown = await response.json().catch(() => null);
      const parsed = z.object({ result: paymentExceptionSchema }).safeParse(body);
      if (!response.ok || !parsed.success) {
        throw new Error("The exception acknowledgement was denied or unavailable.");
      }
      setAcknowledged((current) => ({ ...current, [orderId]: parsed.data.result }));
      setMessage("Exception acknowledged. It remains open until recovery succeeds.");
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "The exception acknowledgement was not saved. Reload and try again.",
      );
    } finally {
      setBusyOrderId(undefined);
    }
  }

  const content = (
    <main className="cms-commerce-admin">
      <h1>Payment exceptions</h1>
      <p>
        Review paid orders that could not be fulfilled. Acknowledgement records staff ownership and
        does not resolve the exception. Recovery resolves it after the order is safely fulfilled.
      </p>
      <p role="status" aria-live="polite">
        {message}
      </p>
      {!canRead ? (
        <p role="status">Payment exception access requires an authorized CMS staff session.</p>
      ) : page ? (
        <>
          <AdminDataTable
            caption="Payment exceptions"
            rows={page.items}
            getRowId={(item) => item.orderId}
            columns={[
              {
                id: "order",
                label: "Order ID",
                render: (item) => <code title={item.orderId}>{item.orderId}</code>,
              },
              { id: "provider", label: "Provider", render: (item) => item.provider },
              {
                id: "exception",
                label: "Exception",
                render: (item) => exceptionLabel(item.kind),
              },
              {
                id: "status",
                label: "Status",
                render: (item) => (item.status === "open" ? "Open" : "Resolved"),
              },
              {
                id: "created",
                label: "Opened at (UTC)",
                render: (item) => paymentExceptionTimestamp(item.createdAt),
              },
              {
                id: "notification",
                label: "Notification",
                render: (item) => item.notification.replaceAll("_", " "),
              },
              {
                id: "acknowledgement",
                label: "Acknowledgement",
                render: (item) => {
                  const current = acknowledged[item.orderId] ?? item;
                  if (current.acknowledgement) {
                    return `Acknowledged by ${current.acknowledgement.actor}`;
                  }
                  if (!canAcknowledge || item.status !== "open") {
                    return "Not acknowledged";
                  }
                  return (
                    <button
                      type="button"
                      disabled={busyOrderId !== undefined}
                      aria-label="Acknowledge exception"
                      onClick={() => void acknowledge(item.orderId)}
                    >
                      {busyOrderId === item.orderId ? "Saving…" : "Acknowledge"}
                    </button>
                  );
                },
              },
            ]}
          />
          {page.items.length === 0 ? (
            <p role="status">No payment exceptions were found on this page.</p>
          ) : null}
          <nav aria-label="Payment exception pages">
            {search.cursor ? <a href="/admin/payment-exceptions">First page</a> : null}
            {page.nextCursor ? <a href={nextPageHref(page.nextCursor)}>Next page</a> : null}
          </nav>
        </>
      ) : (
        <p role="status">
          Payment exceptions are unavailable. Check staff access and reload before taking action.
        </p>
      )}
    </main>
  );

  return canRead ? <AdminShell>{content}</AdminShell> : content;
}
