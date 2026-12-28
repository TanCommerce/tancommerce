import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { useEffect } from "react";
import { z } from "zod";
import { subscriptionPage, submitSubscription } from "../stripe-billing.server.ts";
import { privateHeaders } from "../checkout-client.ts";
import { formatStripeMoney } from "../stripe-money.ts";
import { StoreShell } from "../store-shell.tsx";
import "./storefront.css";

const searchSchema = z.object({
  signup: z.uuid().optional().catch(undefined),
  history: z.boolean().optional().catch(undefined),
  subscriptionAfter: z
    .string()
    .max(216)
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional()
    .catch(undefined),
  invoiceAfter: z
    .string()
    .max(128)
    .regex(/^in_[A-Za-z0-9_]+$/)
    .optional()
    .catch(undefined),
});
const loadSubscription = createServerFn({ method: "GET" })
  .validator(searchSchema)
  .handler(({ data }) =>
    subscriptionPage(
      getRequest(),
      data.signup,
      data.history,
      data.invoiceAfter,
      data.subscriptionAfter,
    ),
  );

export const Route = createFileRoute("/account/subscription")({
  // Keep the browser Origin on same-site form posts for the server’s CSRF check.
  headers: () => ({ ...privateHeaders, "referrer-policy": "same-origin" }),
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => loadSubscription({ data: deps }),
  server: { handlers: { POST: ({ request }) => submitSubscription(request) } },
  component: SubscriptionPage,
});

function BillingDate({ timestamp }: { timestamp: number }) {
  const date = new Date(timestamp * 1000);
  return (
    <time dateTime={date.toISOString()}>
      {new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" }).format(date)}
    </time>
  );
}

function SubscriptionPage() {
  const page = Route.useLoaderData();
  const router = useRouter();
  const providers = "providers" in page ? page.providers : undefined;
  const cancellationDate =
    page.kind === "subscription" ? (page.cancelAt ?? page.periodEnd) : undefined;
  const pending = page.kind === "subscription" && page.status === "pending";

  useEffect(() => {
    if (!pending) {
      return;
    }
    const refresh = window.setInterval(() => void router.invalidate(), 3000);
    const stop = window.setTimeout(() => window.clearInterval(refresh), 45_000);
    return () => {
      window.clearInterval(refresh);
      window.clearTimeout(stop);
    };
  }, [pending, router]);

  return (
    <StoreShell>
      <h1>Subscription</h1>
      {page.kind === "subscription" && (
        <Link
          to="/account/subscription"
          search={{ history: page.history || undefined, subscriptionAfter: page.subscriptionAfter }}
        >
          {page.history ? "Back to canceled subscriptions" : "View current subscriptions"}
        </Link>
      )}
      {page.kind === "subscription" && (
        <p role="status">
          {pending
            ? "Waiting for Stripe to confirm your subscription."
            : `Subscription status: ${page.status.replaceAll("_", " ")}.`}
        </p>
      )}
      {page.kind === "subscription" && (page.status === "active" || page.status === "trialing") && (
        <>
          {page.status === "trialing" && page.trialEnd && (
            <p>
              Trial ends <BillingDate timestamp={page.trialEnd} /> (UTC).
            </p>
          )}
          {page.cancelAt || page.cancelAtPeriodEnd ? (
            <p>
              Cancellation scheduled
              {cancellationDate && (
                <>
                  {" "}
                  for <BillingDate timestamp={cancellationDate} /> (UTC)
                </>
              )}
              .
            </p>
          ) : page.collectionPaused ? (
            <p>
              Payment collection is paused.
              {page.collectionResumesAt && (
                <>
                  {" "}
                  Scheduled to resume <BillingDate timestamp={page.collectionResumesAt} /> (UTC).
                </>
              )}
            </p>
          ) : page.status === "active" && page.periodEnd ? (
            <p>
              Current billing period ends <BillingDate timestamp={page.periodEnd} /> (UTC).
            </p>
          ) : null}
        </>
      )}
      {page.kind === "subscription" &&
        page.pauseEnabled &&
        page.status === "active" &&
        !page.cancelAt &&
        !page.cancelAtPeriodEnd &&
        (!page.collectionPaused || page.selfServicePaused) && (
          <details>
            <summary>
              {page.selfServicePaused ? "Resume payment collection" : "Pause payment collection"}
            </summary>
            <form method="post" action="/account/subscription">
              <input type="hidden" name="signup" value={page.signup} />
              <p>
                {page.selfServicePaused
                  ? "Regular billing resumes on the existing schedule. Invoices voided during the pause stay void."
                  : "Future invoices are voided until you resume. Existing invoices remain payable. Pausing billing does not cancel the subscription."}
              </p>
              {!page.selfServicePaused && (
                <label>
                  Automatic resume date at midnight UTC (optional)
                  <input type="date" name="resumeDate" />
                </label>
              )}
              <button
                type="submit"
                name="intent"
                value={page.selfServicePaused ? "stripe-resume" : "stripe-pause"}
              >
                {page.selfServicePaused ? "Confirm resume" : "Confirm pause"}
              </button>
            </form>
          </details>
        )}
      {pending && (
        <button type="button" onClick={() => void router.invalidate()}>
          Refresh subscription status
        </button>
      )}
      {page.kind === "subscription" && page.renewal?.estimate && (
        <p>Estimated next invoice: {formatStripeMoney(page.renewal.estimate)}.</p>
      )}
      {page.kind === "subscription" && page.planPaymentUrl && (
        <p>
          Your current plan stays active until payment succeeds.{" "}
          <a href={page.planPaymentUrl}>Complete plan payment on Stripe</a>
        </p>
      )}
      {page.kind === "subscription" && page.planOptions.length > 0 && page.renewalRequestId && (
        <details>
          <summary>Change subscription plan</summary>
          {page.planOptions.map((plan) => (
            <form key={plan.priceId} method="post" action="/account/subscription">
              <input type="hidden" name="signup" value={page.signup} />
              <input type="hidden" name="requestId" value={page.renewalRequestId ?? undefined} />
              <input type="hidden" name="priceId" value={plan.priceId} />
              <p>
                {plan.resetsBillingDate
                  ? "The new billing period starts now. Stripe invoices the new period immediately."
                  : "The current renewal date stays the same."}
              </p>
              {(!plan.resetsBillingDate || plan.proration !== "none") && (
                <p>
                  {plan.resetsBillingDate
                    ? "Any prorated credit for unused time is applied to the new invoice."
                    : plan.proration === "always_invoice"
                      ? "Stripe invoices any prorated charge or credit now."
                      : plan.proration === "create_prorations"
                        ? "Stripe includes any prorated charge or credit on a later invoice."
                        : "The new price applies at renewal without prorating the current period."}
                </p>
              )}
              {plan.resetsBillingDate && plan.proration === "none" && (
                <p>Unused time in the current period is not credited.</p>
              )}
              <p>Current quantity: {plan.quantity}.</p>
              {plan.quantityLimit !== undefined && (
                <label>
                  New quantity (optional)
                  <input
                    type="number"
                    name="planQuantity"
                    min={1}
                    max={plan.quantityLimit}
                    step={1}
                  />
                </label>
              )}
              <button type="submit" name="intent" value="stripe-change-plan">
                Select {plan.label} at {formatStripeMoney(plan)} per unit per{" "}
                {plan.intervalCount === 1
                  ? plan.interval
                  : `${plan.intervalCount} ${plan.interval}s`}
              </button>
            </form>
          ))}
        </details>
      )}
      {page.kind === "subscription" && page.renewal && page.renewalRequestId && (
        <details>
          <summary>
            {page.renewal.cancelAtPeriodEnd ? "Keep subscription" : "Cancel subscription"}
          </summary>
          <form method="post" action="/account/subscription">
            <p>
              {page.renewal.cancelAtPeriodEnd
                ? "Resume automatic renewal before the subscription ends."
                : "Cancel at the end of the current billing period."}
            </p>
            <input type="hidden" name="signup" value={page.signup} />
            <input type="hidden" name="requestId" value={page.renewalRequestId} />
            <button
              name="intent"
              value={page.renewal.cancelAtPeriodEnd ? "stripe-keep" : "stripe-cancel"}
              type="submit"
            >
              {page.renewal.cancelAtPeriodEnd ? "Confirm renewal" : "Confirm cancellation"}
            </button>
          </form>
        </details>
      )}
      {page.kind === "subscription" &&
        page.immediateCancellationEnabled &&
        page.renewalRequestId && (
          <details>
            <summary>Cancel subscription immediately</summary>
            <form method="post" action="/account/subscription">
              <input type="hidden" name="signup" value={page.signup} />
              <input type="hidden" name="requestId" value={page.renewalRequestId} />
              <p>Your subscription ends immediately. This action does not issue a refund.</p>
              <button type="submit" name="intent" value="stripe-cancel-now">
                Confirm immediate cancellation
              </button>
            </form>
          </details>
        )}
      {page.kind === "subscription" && page.renewal?.cancelAtPeriodEnd && (
        <p role="status">Cancellation is scheduled for the end of the billing period.</p>
      )}
      {page.kind === "sign-in" && (
        <>
          <p>Sign in to view or start your subscription.</p>
          {page.signInUrl && <a href={page.signInUrl}>Sign in</a>}
          {page.recoveryUrl && (
            <p>
              <a href={page.recoveryUrl}>Recover account access</a>
            </p>
          )}
        </>
      )}
      {(page.kind === "account" || page.kind === "signup") && (
        <Link
          to="/account/subscription"
          search={{ history: page.kind === "account" && page.history ? undefined : true }}
        >
          {page.kind === "account" && page.history
            ? "View current subscriptions"
            : "View canceled subscriptions"}
        </Link>
      )}
      {page.kind === "account" && (
        <section>
          <h2>{page.history ? "Canceled Stripe subscriptions" : "Your Stripe subscriptions"}</h2>
          {page.account ? (
            <>
              {page.account.subscriptions.length === 0 && <p>No subscriptions on this page.</p>}
              <ul>
                {page.account.subscriptions.map((subscription) => (
                  <li key={subscription.signupId}>
                    <Link
                      to="/account/subscription"
                      search={{
                        signup: subscription.signupId,
                        history: page.history || undefined,
                        subscriptionAfter: page.subscriptionAfter,
                      }}
                    >
                      {subscription.status.replaceAll("_", " ")} subscription
                      {subscription.startedAt && (
                        <>
                          {" "}
                          started <BillingDate timestamp={subscription.startedAt} /> (UTC)
                        </>
                      )}
                    </Link>
                  </li>
                ))}
              </ul>
              {page.account.nextCursor && (
                <p>
                  <Link
                    to="/account/subscription"
                    search={{
                      history: page.history || undefined,
                      subscriptionAfter: page.account.nextCursor,
                    }}
                  >
                    Older subscriptions
                  </Link>
                </p>
              )}
            </>
          ) : (
            <p role="alert">Stripe subscriptions are temporarily unavailable. Try refreshing.</p>
          )}
          {page.subscriptionAfter && (
            <p>
              <Link to="/account/subscription" search={{ history: page.history || undefined }}>
                Latest subscriptions
              </Link>
            </p>
          )}
        </section>
      )}
      {page.kind === "signup" && (
        <form method="post" action="/account/subscription">
          <p>{page.planLabel}</p>
          {page.trialDays && (
            <p>{page.trialDays}-day free trial. Stripe collects a payment method at signup.</p>
          )}
          <input type="hidden" name="requestId" value={page.requestId} />
          <button type="submit">Review subscription on Stripe</button>
        </form>
      )}
      {(page.kind === "subscription" || page.kind === "signup" || page.kind === "account") &&
        page.portalAvailable && (
          <form method="post" action="/account/subscription">
            <input type="hidden" name="intent" value="portal" />
            {page.kind === "subscription" && (
              <input type="hidden" name="signup" value={page.signup} />
            )}
            <button type="submit">Manage billing on Stripe</button>
          </form>
        )}
      {page.kind === "unavailable" && !providers?.paystack && !providers?.flutterwave && (
        <p>Subscription signup is unavailable for this account.</p>
      )}
      {page.kind === "subscription" && (page.invoiceHistory || page.invoiceAfter) && (
        <section>
          <h2>Subscription invoices</h2>
          {!page.invoiceHistory && <p>This invoice page is unavailable.</p>}
          {page.invoiceHistory?.invoices.length === 0 && <p>No finalized invoices on this page.</p>}
          {Boolean(page.invoiceHistory?.invoices.length) && (
            <ul>
              {page.invoiceHistory?.invoices.map((invoice) => (
                <li key={invoice.url}>
                  <a href={invoice.url} rel="noreferrer">
                    Invoice {invoice.number}
                  </a>
                  {" · "}
                  <BillingDate timestamp={invoice.createdAt} />
                  {" · "}
                  {formatStripeMoney(invoice)}
                  {" · "}
                  {invoice.status}
                  {invoice.amountRefunded && (
                    <>
                      {" "}
                      ·{" "}
                      {formatStripeMoney({
                        amount: invoice.amountRefunded,
                        currency: invoice.currency,
                      })}{" "}
                      refunded
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
          {page.invoiceAfter && (
            <p>
              <Link
                to="/account/subscription"
                search={{
                  signup: page.signup,
                  history: page.history,
                  subscriptionAfter: page.subscriptionAfter,
                }}
              >
                Latest invoices
              </Link>
            </p>
          )}
          {page.invoiceHistory?.nextCursor && (
            <p>
              <Link
                to="/account/subscription"
                search={{
                  signup: page.signup,
                  history: page.history,
                  invoiceAfter: page.invoiceHistory.nextCursor,
                  subscriptionAfter: page.subscriptionAfter,
                }}
              >
                Older invoices
              </Link>
            </p>
          )}
        </section>
      )}
      {providers?.paystack && (
        <section>
          <h2>Paystack subscription</h2>
          {providers.paystack.status ? (
            <form method="post" action="/account/subscription">
              <p>Status: {providers.paystack.status.replaceAll("_", " ")}.</p>
              <button name="intent" value="paystack-manage" type="submit">
                Manage subscription on Paystack
              </button>
            </form>
          ) : (
            <p>Paystack subscription details are temporarily unavailable.</p>
          )}
        </section>
      )}
      {providers?.flutterwave && (
        <section>
          <h2>Flutterwave subscription</h2>
          {providers.flutterwave.status ? (
            <p>Status: {providers.flutterwave.status}.</p>
          ) : (
            <p>Flutterwave subscription details are temporarily unavailable.</p>
          )}
          {providers.flutterwave.status === "active" && (
            <details>
              <summary>Cancel Flutterwave subscription</summary>
              <form method="post" action="/account/subscription">
                <p>Cancel future payments for this subscription.</p>
                <button name="intent" value="flutterwave-cancel" type="submit">
                  Confirm cancellation
                </button>
              </form>
            </details>
          )}
        </section>
      )}
    </StoreShell>
  );
}
