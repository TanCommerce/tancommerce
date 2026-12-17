import { createFileRoute, useRouter } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { hasPermission } from "@tanstack/cms-core";
import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { useState } from "react";
import { z } from "zod";
import { checkoutCommand, privateHeaders } from "../checkout-client.ts";
import { cmsCheckoutRequest } from "../checkout-host.ts";
import { AdminDataTable } from "../admin-data-table.tsx";
import "../admin-commerce.css";

const search = z.object({
  kind: z.enum(["payment", "fulfillment"]).default("payment"),
  cursor: z.string().optional(),
});
const row = z.object({
  confirmationId: z.string().optional(),
  orderId: z.string().optional(),
  checkoutId: z.string(),
  processingState: z.string().optional(),
  fulfillmentStatus: z.string().optional(),
  diagnosticCode: z.string().nullable().optional(),
  stripeAccountId: z.string().optional(),
  stripeEventId: z.string().optional(),
  stripeSessionId: z.string().nullable().optional(),
  stripePaymentIntentId: z.string().nullable().optional(),
  expectedAmount: z.int().nullable().optional(),
  expectedCurrency: z.string().nullable().optional(),
  observedAmount: z.int().nullable().optional(),
  observedCurrency: z.string().nullable().optional(),
});
const load = createServerFn({ method: "GET" })
  .validator(search)
  .handler(async ({ data }) => {
    const response = await cmsCheckoutRequest(getRequest(), "tancommerceListCheckoutRecovery", {
      kind: data.kind,
      cursor: data.cursor,
    });
    if (!response.ok) {
      return null;
    }
    const body: unknown = await response.json();
    return z
      .object({ result: z.object({ items: z.array(row), nextCursor: z.string().nullable() }) })
      .parse(body).result;
  });

export const Route = createFileRoute("/admin/checkout-recovery")({
  validateSearch: search,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => load({ data: deps }),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Checkout recovery · Admin" }] }),
  component: CheckoutRecovery,
});

function CheckoutRecovery() {
  const records = Route.useLoaderData();
  const { kind } = Route.useSearch();
  const router = useRouter();
  const { session } = Route.useRouteContext();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  async function retry(item: z.infer<typeof row>) {
    setBusy(true);
    try {
      if (item.confirmationId) {
        const result = await checkoutCommand(
          "tancommerceRetryPaymentConfirmation",
          { confirmationId: item.confirmationId },
          z.object({ processingState: z.string() }),
        );
        setMessage("Payment replay " + result.processingState + ".");
      } else if (item.orderId) {
        const result = await checkoutCommand(
          "tancommerceRetryFulfillment",
          { orderId: item.orderId },
          z.object({ fulfillmentStatus: z.string() }),
        );
        setMessage("Fulfillment " + result.fulfillmentStatus + ".");
      }
      await router.invalidate();
    } catch {
      setMessage("The retry could not be completed.");
    } finally {
      setBusy(false);
    }
  }

  const content = (
    <div className="cms-commerce-admin">
      <h1>Checkout recovery</h1>
      {records ? (
        <>
          <nav aria-label="Recovery targets">
            <a href="?kind=payment" aria-current={kind === "payment" ? "page" : undefined}>
              Payments
            </a>{" "}
            ·{" "}
            <a href="?kind=fulfillment" aria-current={kind === "fulfillment" ? "page" : undefined}>
              Fulfillment
            </a>
          </nav>
          <p role="status">{message}</p>
          {records.items.length ? (
            <AdminDataTable
              caption="Checkout recovery targets"
              rows={records.items}
              getRowId={(item) => item.confirmationId ?? item.orderId ?? item.checkoutId}
              columns={[
                { id: "checkout", label: "Checkout", render: (item) => item.checkoutId },
                {
                  id: "status",
                  label: "Status",
                  render: (item) => (
                    <>
                      {item.processingState ?? item.fulfillmentStatus}
                      {item.diagnosticCode && (
                        <p>
                          {item.diagnosticCode}
                          {item.expectedAmount !== null && item.expectedAmount !== undefined && (
                            <>
                              {" "}
                              · Expected {item.expectedAmount} {item.expectedCurrency}
                            </>
                          )}
                          {item.observedAmount !== null && item.observedAmount !== undefined && (
                            <>
                              {" "}
                              · Observed {item.observedAmount} {item.observedCurrency}
                            </>
                          )}
                        </p>
                      )}
                    </>
                  ),
                },
                {
                  id: "references",
                  label: "Stripe references",
                  render: (item) =>
                    [
                      item.stripeAccountId,
                      item.stripeEventId,
                      item.stripeSessionId,
                      item.stripePaymentIntentId,
                    ]
                      .filter(Boolean)
                      .join(" · "),
                },
                {
                  id: "action",
                  label: "Action",
                  render: (item) => (
                    <button type="button" disabled={busy} onClick={() => void retry(item)}>
                      Retry {item.confirmationId ? "payment" : "fulfillment"}
                    </button>
                  ),
                },
              ]}
            />
          ) : (
            <p>There are no recovery targets.</p>
          )}
          {records.nextCursor && (
            <a href={"?" + new URLSearchParams({ kind, cursor: records.nextCursor })}>Next page</a>
          )}
        </>
      ) : (
        <p>Checkout recovery requires an authorized CMS session.</p>
      )}
    </div>
  );
  return hasPermission(session, "content.read") ? (
    <AdminShell>{content}</AdminShell>
  ) : (
    <main>{content}</main>
  );
}
