import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { hasPermission } from "@tanstack/cms-core";
import { useState } from "react";
import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { privateHeaders } from "../checkout-client.ts";
import {
  staffSubscriptionAction,
  readStaffProviderSubscriptions,
  updateStaffProviderSubscription,
} from "../provider-subscriptions.server.ts";
import "../admin-commerce.css";

const search = z.object({
  provider: z.enum(["paystack", "flutterwave"]).catch("paystack"),
  cursor: z.uuid().optional(),
});

const load = createServerFn({ method: "GET" })
  .validator(search)
  .handler(({ data }) => readStaffProviderSubscriptions(getRequest(), data));

const change = createServerFn({ method: "POST" })
  .validator(staffSubscriptionAction)
  .handler(({ data }) => updateStaffProviderSubscription(getRequest(), data));

export const Route = createFileRoute("/admin/provider-subscriptions")({
  validateSearch: search,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => load({ data: deps }),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Paystack and Flutterwave subscriptions · Admin" }] }),
  component: ProviderSubscriptions,
});

function ProviderSubscriptions() {
  const page = Route.useLoaderData();
  const { provider, cursor } = Route.useSearch();
  const { session } = Route.useRouteContext();
  const router = useRouter();
  const [pending, setPending] = useState<z.infer<typeof staffSubscriptionAction>>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const canManage =
    hasPermission(session, "content.publish") &&
    page.kind === "list" &&
    (page.canActivate || page.canCancel);

  async function submitChange() {
    if (!pending || busy) {
      return;
    }
    setBusy(true);
    try {
      const outcome = await change({ data: pending });
      if (outcome === "updated") {
        setMessage(
          pending.action === "activate"
            ? "Subscription activated."
            : pending.provider === "paystack"
              ? "Subscription renewal disabled."
              : "Subscription deactivated.",
        );
        setPending(undefined);
        await router.invalidate();
      } else {
        setMessage("The subscription change could not be confirmed.");
      }
    } catch {
      setMessage("Reload to check the current subscription status.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AdminShell>
      <main className="cms-commerce-admin">
        <h1>Paystack and Flutterwave subscriptions</h1>
        {page.kind === "forbidden" ? (
          <p role="alert">Staff reporting access is required.</p>
        ) : (
          <>
            <nav aria-label="Subscription providers">
              <Link
                to="/admin/provider-subscriptions"
                search={{ provider: "paystack" }}
                onClick={() => setPending(undefined)}
              >
                Paystack
              </Link>{" "}
              <Link
                to="/admin/provider-subscriptions"
                search={{ provider: "flutterwave" }}
                onClick={() => setPending(undefined)}
              >
                Flutterwave
              </Link>
            </nav>
            <p role="status">{message}</p>
            {canManage && pending?.provider === provider && (
              <section aria-label="Confirm subscription change">
                <p>
                  {pending.action === "activate"
                    ? "Reactivate this subscription and allow recurring charges?"
                    : "Deactivate this subscription and stop recurring charges?"}
                </p>
                <button type="button" disabled={busy} onClick={() => void submitChange()}>
                  Confirm
                </button>
                <button type="button" disabled={busy} onClick={() => setPending(undefined)}>
                  Go back
                </button>
              </section>
            )}
            <h2>{provider === "paystack" ? "Paystack" : "Flutterwave"}</h2>
            {page.kind === "unconfigured" && (
              <p>The host has not configured a staff subscription list for this provider.</p>
            )}
            {page.kind === "unavailable" && (
              <p role="alert">The subscriptions could not be loaded.</p>
            )}
            {page.kind === "list" && (
              <>
                {page.items.length === 0 ? (
                  <p>No subscriptions found.</p>
                ) : (
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">Subscription reference</th>
                        <th scope="col">Provider status</th>
                        {canManage && <th scope="col">Actions</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {page.items.map(({ reference, status }) => (
                        <tr key={reference}>
                          <th scope="row">{reference}</th>
                          <td>{status}</td>
                          {canManage && (
                            <td>
                              {(((status === "active" ||
                                (provider === "paystack" && status === "attention")) &&
                                page.canCancel) ||
                                ((status === "cancelled" ||
                                  (provider === "paystack" && status === "non-renewing")) &&
                                  page.canActivate)) && (
                                <button
                                  type="button"
                                  disabled={Boolean(pending)}
                                  onClick={() => {
                                    setMessage("");
                                    setPending({
                                      provider,
                                      reference,
                                      requestId: crypto.randomUUID(),
                                      action:
                                        status === "cancelled" || status === "non-renewing"
                                          ? "activate"
                                          : "cancel",
                                    });
                                  }}
                                >
                                  {status === "cancelled" || status === "non-renewing"
                                    ? provider === "paystack"
                                      ? "Enable renewal"
                                      : "Activate"
                                    : provider === "paystack"
                                      ? "Disable renewal"
                                      : "Deactivate"}
                                </button>
                              )}
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {cursor && (
                  <Link to="/admin/provider-subscriptions" search={{ provider }}>
                    First page
                  </Link>
                )}
                {page.nextCursor && (
                  <Link
                    to="/admin/provider-subscriptions"
                    search={{ provider, cursor: page.nextCursor }}
                  >
                    Next page
                  </Link>
                )}
              </>
            )}
          </>
        )}
      </main>
    </AdminShell>
  );
}
