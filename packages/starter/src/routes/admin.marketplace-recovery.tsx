import { hasPermission } from "@tanstack/cms-core";
import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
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
  outcome: z.string().optional(),
  paymentStatus: z.string().optional(),
  fulfillmentStatus: z.string().optional(),
  diagnosticCode: z.string().nullable().optional(),
  expectedAmount: z.number().int().nullable().optional(),
  expectedCurrency: z.string().nullable().optional(),
  observedAmount: z.number().int().nullable().optional(),
  observedCurrency: z.string().nullable().optional(),
  amount: z.number().int().nullable().optional(),
  currency: z.string().nullable().optional(),
});
const load = createServerFn({ method: "GET" })
  .validator(search)
  .handler(async ({ data }) => {
    const response = await cmsCheckoutRequest(getRequest(), "tancommerceListMarketplaceRecovery", {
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

export const Route = createFileRoute("/admin/marketplace-recovery")({
  validateSearch: search,
  loaderDeps: ({ search: value }) => value,
  loader: ({ deps }) => load({ data: deps }),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Marketplace recovery · Admin" }] }),
  component: MarketplaceRecovery,
});

function MarketplaceRecovery() {
  const records = Route.useLoaderData();
  const { kind } = Route.useSearch();
  const router = useRouter();
  const { session } = Route.useRouteContext();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function retry(item: z.infer<typeof row>) {
    const targetId = item.confirmationId ?? item.orderId;
    if (!targetId) {
      return;
    }
    setBusy(true);
    try {
      const result = await checkoutCommand(
        "tancommerceRetryMarketplaceRecovery",
        { kind, targetId },
        z.object({
          processingState: z.string().optional(),
          fulfillmentStatus: z.string().optional(),
        }),
      );
      setMessage(
        "Marketplace recovery " + (result.processingState ?? result.fulfillmentStatus) + ".",
      );
      await router.invalidate();
    } catch {
      setMessage("The marketplace recovery action could not be completed.");
    } finally {
      setBusy(false);
    }
  }

  const content = (
    <div className="cms-commerce-admin">
      <h1>Marketplace recovery</h1>
      {records ? (
        <>
          <nav aria-label="Marketplace recovery targets">
            <a href="?kind=payment" aria-current={kind === "payment" ? "page" : undefined}>
              Payments
            </a>{" "}
            ·{" "}
            <a href="?kind=fulfillment" aria-current={kind === "fulfillment" ? "page" : undefined}>
              Fulfillment
            </a>
          </nav>
          <p role="status" aria-live="polite">
            {message}
          </p>
          {records.items.length ? (
            <AdminDataTable
              caption="Authorized marketplace recovery targets"
              rows={records.items}
              getRowId={(item) => item.confirmationId ?? item.orderId ?? item.checkoutId}
              columns={[
                { id: "checkout", label: "Checkout", render: (item) => item.checkoutId },
                {
                  id: "status",
                  label: "Status",
                  render: (item) => (
                    <>
                      {item.processingState ?? item.fulfillmentStatus ?? item.paymentStatus}
                      {item.diagnosticCode && <p>{item.diagnosticCode}</p>}
                      {item.expectedAmount !== null && item.expectedAmount !== undefined && (
                        <p>
                          Expected {item.expectedAmount} {item.expectedCurrency}
                        </p>
                      )}
                      {item.observedAmount !== null && item.observedAmount !== undefined && (
                        <p>
                          Observed {item.observedAmount} {item.observedCurrency}
                        </p>
                      )}
                    </>
                  ),
                },
                {
                  id: "amount",
                  label: "Payment amount",
                  render: (item) => (
                    <>
                      {item.amount ?? item.expectedAmount ?? "—"}{" "}
                      {item.currency ?? item.expectedCurrency ?? ""}
                    </>
                  ),
                },
                {
                  id: "action",
                  label: "Action",
                  render: (item) => (
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={`Retry ${kind} recovery for checkout ${item.checkoutId}`}
                      onClick={() => void retry(item)}
                    >
                      Retry {kind}
                    </button>
                  ),
                },
              ]}
            />
          ) : (
            <p>There are no authorized marketplace recovery targets.</p>
          )}
          {records.nextCursor && (
            <a href={"?" + new URLSearchParams({ kind, cursor: records.nextCursor })}>Next page</a>
          )}
        </>
      ) : (
        <p>Marketplace recovery requires an authorized CMS staff session.</p>
      )}
    </div>
  );
  return hasPermission(session, "content.read") ? (
    <AdminShell>{content}</AdminShell>
  ) : (
    <main>{content}</main>
  );
}
