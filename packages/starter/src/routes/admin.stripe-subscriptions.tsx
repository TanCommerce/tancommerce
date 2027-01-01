import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { hasPermission } from "@tanstack/cms-core";
import { useState } from "react";
import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { privateHeaders } from "../checkout-client.ts";
import { formatStripeMoney } from "../stripe-money.ts";
import {
  stripeStaffCancellation,
  stripeStaffCollection,
  stripeStaffCoolingOffNotice,
  stripeStaffImmediateCancellation,
  stripeStaffInvoices,
  stripeStaffSubscriptions,
} from "../stripe-billing.server.ts";
import "../admin-commerce.css";

const statusFilter = z.enum([
  "active",
  "trialing",
  "past_due",
  "unpaid",
  "paused",
  "canceled",
  "incomplete",
  "incomplete_expired",
]);
const search = z.object({
  status: statusFilter.optional().catch(undefined),
  cursor: z.uuid().optional().catch(undefined),
  signup: z.uuid().optional(),
  invoiceAfter: z
    .string()
    .max(128)
    .regex(/^in_[A-Za-z0-9_]+$/)
    .optional(),
});

function statusLabel(status: string) {
  return status.charAt(0).toUpperCase() + status.slice(1).replaceAll("_", " ");
}

const load = createServerFn({ method: "GET" })
  .validator(search)
  .handler(async ({ data }) => {
    const request = getRequest();
    const result = await stripeStaffSubscriptions(request, data);
    const invoices =
      result.kind === "list" && data.signup
        ? await stripeStaffInvoices(request, { signupId: data.signup, after: data.invoiceAfter })
        : null;
    return { result, invoices };
  });

const actions = {
  cancel: {
    label: "Cancel at period end",
    confirmation: "End this subscription at the end of the current billing period?",
    success: "Cancellation scheduled.",
  },
  end: {
    label: "Cancel immediately",
    confirmation:
      "Cancel this subscription now? Access ends immediately. Stripe may stop automatic collection of the customer’s finalized invoices. This action issues no refund.",
    success: "Subscription canceled.",
  },
  keep: {
    label: "Keep subscription",
    confirmation: "Keep this subscription and continue billing at the next renewal?",
    success: "Scheduled cancellation removed.",
  },
  pause: {
    label: "Pause billing",
    confirmation:
      "Pause payment collection for this subscription? Stripe will void invoices generated during the pause.",
    success: "Payment collection paused.",
  },
  resume: {
    label: "Resume billing",
    confirmation: "Resume payment collection for future invoices?",
    success: "Payment collection resumed.",
  },
} as const;
type Action = keyof typeof actions;

const changeSubscription = createServerFn({ method: "POST" })
  .validator(
    z.object({
      signupId: z.uuid(),
      requestId: z.uuid(),
      action: z.enum(["cancel", "end", "keep", "pause", "resume"]),
    }),
  )
  .handler(({ data: { action, ...input } }) => {
    if (action === "end") {
      return stripeStaffImmediateCancellation(getRequest(), input);
    }
    return action === "cancel" || action === "keep"
      ? stripeStaffCancellation(getRequest(), { ...input, cancel: action === "cancel" })
      : stripeStaffCollection(getRequest(), { ...input, paused: action === "pause" });
  });

const sendCoolingOffNotice = createServerFn({ method: "POST" })
  .validator(z.object({ signupId: z.uuid(), requestId: z.uuid() }))
  .handler(({ data }) => stripeStaffCoolingOffNotice(getRequest(), data));

export const Route = createFileRoute("/admin/stripe-subscriptions")({
  validateSearch: search,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => load({ data: deps }),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Stripe subscriptions · Admin" }] }),
  component: StaffStripeSubscriptions,
});

function StaffStripeSubscriptions() {
  const { result, invoices } = Route.useLoaderData();
  const { status, cursor, signup, invoiceAfter } = Route.useSearch();
  const { session } = Route.useRouteContext();
  const router = useRouter();
  const [pending, setPending] = useState<{ signupId: string; requestId: string; action: Action }>();
  const [pendingNotice, setPendingNotice] = useState<{ signupId: string; requestId: string }>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const canManage = hasPermission(session, "content.publish");

  async function confirmChange() {
    if (!pending || busy) {
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const outcome = await changeSubscription({
        data: pending,
      });
      setMessage(
        outcome === "updated"
          ? actions[pending.action].success
          : "The subscription could not be updated.",
      );
      if (outcome === "updated") {
        setPending(undefined);
        await router.invalidate();
      }
    } catch {
      setMessage("The subscription could not be refreshed. Reload to check its current status.");
    } finally {
      setBusy(false);
    }
  }
  async function confirmNotice() {
    if (!pendingNotice || busy) {
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const outcome = await sendCoolingOffNotice({ data: pendingNotice });
      if (outcome.status === "sent") {
        setMessage("UK cooling-off notice sent.");
        setPendingNotice(undefined);
      } else if (outcome.status === "queued") {
        setMessage("Notice delivery is queued. Reload later to check its status.");
        setPendingNotice(undefined);
      } else if (outcome.status === "unsupported") {
        setMessage(`Notice not sent. ${outcome.reason.replaceAll("_", " ")}.`);
        setPendingNotice(undefined);
      } else {
        setMessage("Notice delivery could not be completed. Check its status before retrying.");
      }
      await router.invalidate();
    } catch {
      setMessage("Notice delivery could not be confirmed. Check its status before retrying.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <AdminShell>
      <main className="cms-commerce-admin">
        <h1>Stripe subscriptions</h1>
        {result.kind === "forbidden" && <p role="alert">Staff reporting access is required.</p>}
        {result.kind === "unconfigured" && <p>Stripe subscriptions are not configured.</p>}
        {result.kind === "unavailable" && (
          <p role="alert">The subscriptions could not be loaded.</p>
        )}
        {result.kind === "list" && (
          <>
            <p role="status">{message}</p>
            {pending && (
              <section aria-label="Confirm subscription change">
                <p>{actions[pending.action].confirmation}</p>
                <button type="button" disabled={busy} onClick={() => void confirmChange()}>
                  Confirm
                </button>
                <button type="button" disabled={busy} onClick={() => setPending(undefined)}>
                  Go back
                </button>
              </section>
            )}
            {pendingNotice && (
              <section aria-label="Confirm UK cooling-off notice">
                <p>
                  Send a UK cooling-off notice for this subscription’s current renewal? The existing
                  14-day deadline is preserved after a notice has been sent.
                </p>
                <button type="button" disabled={busy} onClick={() => void confirmNotice()}>
                  Confirm and send notice
                </button>
                <button type="button" disabled={busy} onClick={() => setPendingNotice(undefined)}>
                  Go back
                </button>
              </section>
            )}
            <p>{result.list.livemode ? "Live Stripe account" : "Stripe sandbox"}</p>
            {signup && (
              <section aria-label="Subscription invoices">
                <h2>Subscription invoices</h2>
                <p>Signup {signup}</p>
                {!invoices && <p role="alert">The invoice page is unavailable.</p>}
                {invoices?.invoices.length === 0 && <p>No finalized invoices on this page.</p>}
                {invoices?.invoices.length ? (
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">Invoice</th>
                        <th scope="col">Date (UTC)</th>
                        <th scope="col">Status</th>
                        <th scope="col">Total</th>
                        <th scope="col">Confirmed refund</th>
                      </tr>
                    </thead>
                    <tbody>
                      {invoices.invoices.map((invoice) => (
                        <tr key={invoice.number}>
                          <th scope="row">{invoice.number}</th>
                          <td>{new Date(invoice.createdAt * 1000).toISOString().slice(0, 10)}</td>
                          <td>{statusLabel(invoice.status)}</td>
                          <td>{formatStripeMoney(invoice)}</td>
                          <td>
                            {invoice.amountRefunded === undefined
                              ? "—"
                              : formatStripeMoney({
                                  amount: invoice.amountRefunded,
                                  currency: invoice.currency,
                                })}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : null}
                {invoiceAfter && (
                  <Link to="/admin/stripe-subscriptions" search={{ status, cursor, signup }}>
                    First invoice page
                  </Link>
                )}
                {invoices?.nextCursor && (
                  <Link
                    to="/admin/stripe-subscriptions"
                    search={{ status, cursor, signup, invoiceAfter: invoices.nextCursor }}
                  >
                    Next invoice page
                  </Link>
                )}
              </section>
            )}
            <form method="get">
              <label htmlFor="subscription-status">Subscription status</label>
              <select id="subscription-status" name="status" defaultValue={status ?? ""}>
                <option value="">All statuses</option>
                {statusFilter.options.map((value) => (
                  <option value={value} key={value}>
                    {statusLabel(value)}
                  </option>
                ))}
              </select>
              <button type="submit">Filter</button>
            </form>
            {result.list.items.length === 0 ? (
              <p>No subscriptions found.</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th scope="col">Signup</th>
                    <th scope="col">Plan</th>
                    <th scope="col">Status</th>
                    {canManage && <th scope="col">Actions</th>}
                    <th scope="col">Invoices</th>
                  </tr>
                </thead>
                <tbody>
                  {result.list.items.map((row) => (
                    <tr key={row.signupId}>
                      <th scope="row">{row.signupId}</th>
                      <td>{row.plan}</td>
                      <td>
                        {statusLabel(row.status)}
                        {row.collectionPaused && " · Payment collection paused"}
                        {row.cancelAtPeriodEnd && " · Ends at period end"}
                      </td>
                      {canManage && (
                        <td>
                          {[
                            ...(row.canScheduleCancellation
                              ? ([row.cancelAtPeriodEnd ? "keep" : "cancel"] as const)
                              : []),
                            ...(row.canCancelImmediately ? (["end"] as const) : []),
                            ...(row.canChangeCollection
                              ? ([row.collectionPaused ? "resume" : "pause"] as const)
                              : []),
                          ].map((action) => (
                            <button
                              key={action}
                              type="button"
                              disabled={Boolean(pending)}
                              onClick={() => {
                                setMessage("");
                                setPending({
                                  signupId: row.signupId,
                                  requestId: crypto.randomUUID(),
                                  action,
                                });
                              }}
                            >
                              {actions[action].label}
                            </button>
                          ))}
                          {row.canRequestCoolingOffNotice && (
                            <button
                              type="button"
                              disabled={Boolean(pending || pendingNotice)}
                              onClick={() => {
                                setMessage("");
                                setPendingNotice({
                                  signupId: row.signupId,
                                  requestId: crypto.randomUUID(),
                                });
                              }}
                            >
                              Send UK cooling-off notice
                            </button>
                          )}
                        </td>
                      )}
                      <td>
                        <Link
                          to="/admin/stripe-subscriptions"
                          search={{ status, cursor, signup: row.signupId }}
                          aria-label={`View invoices for signup ${row.signupId}`}
                        >
                          View invoices
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {cursor && (
              <Link to="/admin/stripe-subscriptions" search={{ status }}>
                First page
              </Link>
            )}
            {result.list.nextCursor && (
              <Link
                to="/admin/stripe-subscriptions"
                search={{ status, cursor: result.list.nextCursor }}
              >
                Next page
              </Link>
            )}
          </>
        )}
      </main>
    </AdminShell>
  );
}
