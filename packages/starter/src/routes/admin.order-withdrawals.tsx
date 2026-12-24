import { hasPermission } from "@tanstack/cms-core";
import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { z } from "zod";
import { checkoutCommand, privateHeaders } from "../checkout-client.ts";
import "../admin-commerce.css";

const pageSchema = z.object({
  items: z.array(
    z.object({
      id: z.hash("sha256"),
      revision: z.int().positive(),
      orderId: z.string().optional(),
      orderNumber: z.string(),
      firstName: z.string(),
      lastName: z.string(),
      email: z.email(),
      scope: z.enum(["full", "items"]),
      details: z.string(),
      createdAt: z.int(),
      olderThan14Days: z.boolean().optional(),
      reviewedAt: z.int().optional(),
    }),
  ),
  nextCursor: z.hash("sha256").nullable(),
});
const reviewResult = z.object({ reviewed: z.literal(true) });

export const Route = createFileRoute("/admin/order-withdrawals")({
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Order withdrawals · Admin" }] }),
  component: WithdrawalQueue,
});

function WithdrawalQueue() {
  const { session } = Route.useRouteContext();
  const canRead =
    hasPermission(session, "content.read") &&
    !session.agent &&
    !session.scope?.apiKeyId &&
    !session.scope?.collections;
  const canReview = canRead && hasPermission(session, "content.publish");
  const [loaded, setLoaded] = useState<{
    key: string;
    page: z.infer<typeof pageSchema> | null;
    error?: string;
  } | null>(null);
  const [message, setMessage] = useState("");
  const [cursor, setCursor] = useState<string | undefined>();
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const loadKey = JSON.stringify([cursor, reload]);
  const page = loaded?.key === loadKey ? loaded.page : null;
  const loadError = loaded?.key === loadKey ? loaded.error : undefined;

  useEffect(() => {
    if (!canRead) {
      return;
    }
    const controller = new AbortController();
    const url = new URL("/api/cms/v1/ops/tancommerceListOrderWithdrawals", window.location.origin);
    url.searchParams.set("input", JSON.stringify({ cursor, limit: 25 }));
    void fetch(url, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error("Unavailable");
        }
        const body: unknown = await response.json();
        const result = z.object({ result: pageSchema }).parse(body).result;
        if (!controller.signal.aborted) {
          setLoaded({ key: loadKey, page: result });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setLoaded({
            key: loadKey,
            page: null,
            error: "The withdrawal queue is unavailable for this account.",
          });
        }
      });
    return () => controller.abort();
  }, [canRead, cursor, loadKey]);

  async function review(id: string, revision: number) {
    if (!canReview || busy) {
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      await checkoutCommand("tancommerceReviewOrderWithdrawal", { id, revision }, reviewResult);
      setReload((value) => value + 1);
    } catch {
      setMessage("The request could not be updated. Reload the queue and try again.");
    } finally {
      setBusy(false);
    }
  }

  const content = (
    <div className="cms-commerce-admin">
      <h1>Order withdrawals</h1>
      <a href="/admin/orders">Back to orders</a>
      {!canRead && <p role="status">Authorized CMS staff access is required.</p>}
      {(message || loadError) && <p role="alert">{message || loadError}</p>}
      {canRead && !page && !loadError && <p role="status">Loading requests…</p>}
      {page?.items.length === 0 && <p>No withdrawal requests.</p>}
      {page?.items.map((item) => (
        <article
          key={item.id}
          className="my-4 rounded-lg border border-border bg-card p-4 text-card-foreground"
        >
          <h2>Order {item.orderNumber}</h2>
          <p>
            {item.firstName} {item.lastName} · {item.email}
          </p>
          <p>
            {item.orderId ? "Matched order" : "Manual matching required"} ·{" "}
            {item.scope === "full" ? "Full order" : "Specific items"}
          </p>
          {item.details && <p>{item.details}</p>}
          {item.olderThan14Days && (
            <p>
              Order placed more than 14 days ago. Check the delivery date and applicable policy.
            </p>
          )}
          {item.reviewedAt ? (
            <p>Reviewed</p>
          ) : (
            canReview && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void review(item.id, item.revision)}
              >
                Mark reviewed
              </button>
            )
          )}
        </article>
      ))}
      {page?.nextCursor && (
        <button type="button" onClick={() => setCursor(page.nextCursor ?? undefined)}>
          Next page
        </button>
      )}
      {cursor && (
        <button type="button" onClick={() => setCursor(undefined)}>
          First page
        </button>
      )}
    </div>
  );
  return canRead ? <AdminShell>{content}</AdminShell> : <main>{content}</main>;
}
