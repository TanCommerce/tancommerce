import { hasPermission } from "@tanstack/cms-core";
import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { useState } from "react";
import { z } from "zod";
import { checkoutCommand, privateHeaders } from "../checkout-client.ts";
import { cmsCheckoutRequest } from "../checkout-host.ts";
import {
  sellerApplication,
  sellerApplicationStatus,
  sellerApplicationStatusLabel,
} from "../seller-application.ts";
import "../admin-commerce.css";

const pageSize = 25;
const search = z.object({
  status: sellerApplicationStatus.default("pending").catch("pending"),
  offset: z.int().nonnegative().default(0).catch(0),
});
const queue = z.object({
  total: z.int().nonnegative(),
  applications: z.array(
    sellerApplication.extend({
      id: z.string(),
      revision: z.int().positive(),
      verifiedEmail: z.email(),
    }),
  ),
});
const load = createServerFn({ method: "GET" })
  .validator(search)
  .handler(async ({ data }) => {
    const response = await cmsCheckoutRequest(getRequest(), "tancommerceListSellerApplications", {
      ...data,
      limit: pageSize,
    });
    if (!response.ok) {
      return null;
    }
    const body: unknown = await response.json();
    return z.object({ result: queue }).safeParse(body).data?.result ?? null;
  });

export const Route = createFileRoute("/admin/seller-applications")({
  validateSearch: search,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => load({ data: deps }),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Seller applications · Admin" }] }),
  component: SellerApplications,
});

function SellerApplications() {
  const result = Route.useLoaderData();
  const { session } = Route.useRouteContext();
  const { status, offset } = Route.useSearch();
  const router = useRouter();
  const [busy, setBusy] = useState<string>();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function decide(id: string, revision: number, decision: "approved" | "declined") {
    setBusy(id);
    setError("");
    setMessage("");
    try {
      await checkoutCommand(
        "tancommerceDecideSellerApplication",
        { id, revision, status: decision },
        sellerApplication,
      );
      setMessage(decision === "approved" ? "Application approved." : "Application declined.");
      await router.invalidate();
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : "The decision could not be saved.");
      await router.invalidate();
    } finally {
      setBusy(undefined);
    }
  }

  const content = (
    <div className="cms-commerce-admin">
      <h1>Seller applications</h1>
      {result ? (
        <>
          <nav aria-label="Application status">
            {sellerApplicationStatus.options.map((option) => (
              <Link
                key={option}
                to="/admin/seller-applications"
                search={{ status: option, offset: 0 }}
                aria-current={status === option ? "page" : undefined}
              >
                {sellerApplicationStatusLabel[option]}
              </Link>
            ))}
          </nav>
          {result.applications.length === 0 ? (
            <p>No {status} applications on this page.</p>
          ) : (
            <ul aria-label="Seller applications">
              {result.applications.map((item) => (
                <li key={item.id}>
                  <h2>{item.displayName}</h2>
                  <p>{item.verifiedEmail}</p>
                  <p>{item.description}</p>
                  {item.payoutCountry && <p>Payout country: {item.payoutCountry}</p>}
                  {item.website && <p className="break-all">Website: {item.website}</p>}
                  <p>{sellerApplicationStatusLabel[item.status]}</p>
                  {item.status === "pending" && (
                    <div aria-label={`Decide application from ${item.displayName}`}>
                      <button
                        type="button"
                        disabled={busy !== undefined}
                        onClick={() => void decide(item.id, item.revision, "approved")}
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        disabled={busy !== undefined}
                        onClick={() => void decide(item.id, item.revision, "declined")}
                      >
                        Decline
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          <nav aria-label="Application pages">
            {offset > 0 && (
              <Link
                to="/admin/seller-applications"
                search={{ status, offset: Math.max(0, offset - pageSize) }}
              >
                Previous
              </Link>
            )}
            {offset + pageSize < result.total && (
              <Link to="/admin/seller-applications" search={{ status, offset: offset + pageSize }}>
                Next
              </Link>
            )}
          </nav>
          {message && <p role="status">{message}</p>}
          {error && <p role="alert">{error}</p>}
        </>
      ) : (
        <p role="status">Seller application review requires a marketplace staff grant.</p>
      )}
    </div>
  );
  return hasPermission(session, "content.read") ? (
    <AdminShell>{content}</AdminShell>
  ) : (
    <main>{content}</main>
  );
}
