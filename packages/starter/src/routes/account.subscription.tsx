import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { subscriptionPage, submitSubscription } from "../stripe-billing.server.ts";
import { privateHeaders } from "../checkout-client.ts";
import { StoreShell } from "../store-shell.tsx";
import "./storefront.css";

const loadSubscription = createServerFn({ method: "GET" }).handler(() =>
  subscriptionPage(getRequest()),
);

export const Route = createFileRoute("/account/subscription")({
  headers: () => privateHeaders,
  loader: () => loadSubscription(),
  server: { handlers: { POST: ({ request }) => submitSubscription(request) } },
  component: SubscriptionPage,
});

function SubscriptionPage() {
  const plan = Route.useLoaderData();
  return (
    <StoreShell>
      <h1>Subscription</h1>
      {plan?.status ? (
        <p role="status">Subscription status: {plan.status.replaceAll("_", " ")}.</p>
      ) : plan ? (
        <form method="post" action="/account/subscription">
          <p>{plan.planLabel}</p>
          <input type="hidden" name="requestId" value={plan.requestId} />
          <button type="submit">Review subscription on Stripe</button>
        </form>
      ) : (
        <p>Subscription signup is unavailable for this account.</p>
      )}
    </StoreShell>
  );
}
