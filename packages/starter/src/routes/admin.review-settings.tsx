import { hasPermission } from "@tanstack/cms-core";
import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod";
import { checkoutCommand, privateHeaders } from "../checkout-client.ts";
import { cmsCheckoutRequest } from "../checkout-host.ts";
import "../admin-commerce.css";

const settingsSchema = z.object({
  enabled: z.boolean(),
  verifiedOwnersOnly: z.boolean(),
  showVerifiedOwnerLabel: z.boolean(),
  ratingsEnabled: z.boolean(),
  ratingRequired: z.boolean(),
  reviewRequestsEnabled: z.boolean(),
  reviewRequestDelayDays: z.number().int().min(1).max(60),
  revision: z.number().int().nonnegative(),
  reviewRequestsAvailable: z.boolean(),
});
const reviewOverviewSchema = settingsSchema.extend({ pendingReviewCount: z.int().nonnegative() });
const load = createServerFn({ method: "GET" }).handler(async () => {
  const response = await cmsCheckoutRequest(
    getRequest(),
    "tancommerceGetProductReviewSettings",
    {},
  );
  if (!response.ok) {
    return null;
  }
  const body: unknown = await response.json();
  return z.object({ result: reviewOverviewSchema }).parse(body).result;
});

export const Route = createFileRoute("/admin/review-settings")({
  loader: () => load(),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Review settings · Admin" }] }),
  component: ReviewSettings,
});

function ReviewSettings() {
  const current = Route.useLoaderData();
  const router = useRouter();
  const { session } = Route.useRouteContext();
  const [enabled, setEnabled] = useState(current?.enabled ?? true);
  const [verifiedOwnersOnly, setVerifiedOwnersOnly] = useState(current?.verifiedOwnersOnly ?? true);
  const [showVerifiedOwnerLabel, setShowVerifiedOwnerLabel] = useState(
    current?.showVerifiedOwnerLabel ?? true,
  );
  const [ratingsEnabled, setRatingsEnabled] = useState(current?.ratingsEnabled ?? true);
  const [ratingRequired, setRatingRequired] = useState(current?.ratingRequired ?? true);
  const [reviewRequestsEnabled, setReviewRequestsEnabled] = useState(
    current?.reviewRequestsEnabled ?? false,
  );
  const [reviewRequestDelayDays, setReviewRequestDelayDays] = useState(
    current?.reviewRequestDelayDays ?? 7,
  );
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const canManage =
    hasPermission(session, "content.write") &&
    !session.agent &&
    !session.scope?.apiKeyId &&
    !session.scope?.collections;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!current || !canManage) {
      return;
    }
    setBusy(true);
    setMessage("Saving review settings.");
    try {
      await checkoutCommand(
        "tancommerceSaveProductReviewSettings",
        {
          enabled,
          verifiedOwnersOnly,
          showVerifiedOwnerLabel,
          ratingsEnabled,
          ratingRequired,
          reviewRequestsEnabled,
          reviewRequestDelayDays,
          expectedRevision: current.revision,
        },
        settingsSchema,
      );
      setMessage("Review settings saved.");
      await router.invalidate();
    } catch {
      setMessage(
        "Review settings were not saved. Reload to check the current revision and access.",
      );
    } finally {
      setBusy(false);
    }
  }

  const content = (
    <div className="cms-commerce-admin">
      <h1>Review settings</h1>
      {current ? (
        <>
          <p>
            Store-wide review policy, revision {current.revision}. Product-level availability is
            managed in each product editor. Shopper reviews remain pending until staff approve them.
          </p>
          <p>
            {current.pendingReviewCount} pending{" "}
            {current.pendingReviewCount === 1 ? "review" : "reviews"}.{" "}
            <Link to="/admin/review-moderation" search={{ status: "pending", offset: 0 }}>
              Open review queue
            </Link>
          </p>
          <form onSubmit={(event) => void save(event)}>
            <label className="cms-commerce-check" htmlFor="product-reviews-enabled">
              <input
                id="product-reviews-enabled"
                type="checkbox"
                checked={enabled}
                disabled={!canManage || busy}
                onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  setEnabled(checked);
                  if (!checked) {
                    setReviewRequestsEnabled(false);
                  }
                }}
              />
              Enable product reviews across the store
            </label>
            <label className="cms-commerce-check" htmlFor="product-reviews-verified-only">
              <input
                id="product-reviews-verified-only"
                type="checkbox"
                checked={verifiedOwnersOnly}
                disabled={!canManage || busy}
                onChange={(event) => setVerifiedOwnersOnly(event.currentTarget.checked)}
              />
              Require a verified purchase to submit a review
            </label>
            <label className="cms-commerce-check" htmlFor="product-reviews-show-verified-label">
              <input
                id="product-reviews-show-verified-label"
                type="checkbox"
                checked={showVerifiedOwnerLabel}
                disabled={!canManage || busy}
                onChange={(event) => setShowVerifiedOwnerLabel(event.currentTarget.checked)}
              />
              Show a verified owner label on reviews from purchasers
            </label>
            <label className="cms-commerce-check" htmlFor="product-reviews-ratings-enabled">
              <input
                id="product-reviews-ratings-enabled"
                type="checkbox"
                checked={ratingsEnabled}
                disabled={!canManage || busy}
                onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  setRatingsEnabled(checked);
                  if (!checked) {
                    setReviewRequestsEnabled(false);
                  }
                }}
              />
              Enable star ratings on reviews
            </label>
            <label className="cms-commerce-check" htmlFor="product-reviews-rating-required">
              <input
                id="product-reviews-rating-required"
                type="checkbox"
                checked={ratingRequired}
                disabled={!ratingsEnabled || !canManage || busy}
                onChange={(event) => setRatingRequired(event.currentTarget.checked)}
              />
              Require a star rating when ratings are enabled
            </label>
            <label className="cms-commerce-check" htmlFor="product-review-requests-enabled">
              <input
                id="product-review-requests-enabled"
                type="checkbox"
                checked={reviewRequestsEnabled}
                disabled={
                  !canManage ||
                  busy ||
                  !current.reviewRequestsAvailable ||
                  !enabled ||
                  !ratingsEnabled
                }
                onChange={(event) => setReviewRequestsEnabled(event.currentTarget.checked)}
              />
              Send a review request after an order is completed
            </label>
            <label
              className="grid gap-2 text-sm font-medium"
              htmlFor="product-review-request-delay"
            >
              Wait days before sending the review request
              <input
                id="product-review-request-delay"
                type="number"
                min={1}
                max={60}
                step={1}
                value={reviewRequestDelayDays}
                disabled={!canManage || busy || !reviewRequestsEnabled}
                onChange={(event) => setReviewRequestDelayDays(Number(event.currentTarget.value))}
                className="min-h-10 w-32 rounded-md border border-input bg-background px-3 py-2 text-foreground"
              />
            </label>
            {!current.reviewRequestsAvailable && (
              <p role="status">
                Review requests need a secure public store URL, a configured mail adapter, and
                durable CMS event scheduling.
              </p>
            )}
            <p role="status" aria-live="polite">
              {message}
            </p>
            <button type="submit" disabled={!canManage || busy}>
              {busy ? "Saving…" : "Save review settings"}
            </button>
          </form>
        </>
      ) : (
        <p role="status">Review settings require an authenticated CMS staff session.</p>
      )}
    </div>
  );

  return hasPermission(session, "content.read") ? (
    <AdminShell>{content}</AdminShell>
  ) : (
    <main>{content}</main>
  );
}
