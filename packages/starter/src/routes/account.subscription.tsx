import { createFileRoute, useRouter } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { useEffect } from "react";
import { z } from "zod";
import { subscriptionPage, submitSubscription } from "../stripe-billing.server.ts";
import { privateHeaders } from "../checkout-client.ts";
import { StoreShell } from "../store-shell.tsx";
import "./storefront.css";

const searchSchema = z.object({ signup: z.uuid().optional().catch(undefined) });
const loadSubscription = createServerFn({ method: "GET" })
  .validator(searchSchema)
  .handler(({ data }) => subscriptionPage(getRequest(), data.signup));

export const Route = createFileRoute("/account/subscription")({
  headers: () => privateHeaders,
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => loadSubscription({ data: deps }),
  server: { handlers: { POST: ({ request }) => submitSubscription(request) } },
  component: SubscriptionPage,
});

function SubscriptionPage() {
  const page = Route.useLoaderData();
  const router = useRouter();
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
        <p role="status">
          {pending
            ? "Waiting for Stripe to confirm your subscription."
            : `Subscription status: ${page.status.replaceAll("_", " ")}.`}
        </p>
      )}
      {pending && (
        <button type="button" onClick={() => void router.invalidate()}>
          Refresh subscription status
        </button>
      )}
      {page.kind === "sign-in" && (
        <>
          <p>Sign in to view or start your subscription.</p>
          {page.signInUrl && <a href={page.signInUrl}>Sign in</a>}
        </>
      )}
      {page.kind === "signup" && (
        <form method="post" action="/account/subscription">
          <p>{page.planLabel}</p>
          <input type="hidden" name="requestId" value={page.requestId} />
          <button type="submit">Review subscription on Stripe</button>
        </form>
      )}
      {(page.kind === "subscription" || page.kind === "signup") && page.portalAvailable && (
        <form method="post" action="/account/subscription">
          <input type="hidden" name="intent" value="portal" />
          {page.kind === "subscription" && (
            <input type="hidden" name="signup" value={page.signup} />
          )}
          <button type="submit">Manage billing on Stripe</button>
        </form>
      )}
      {page.kind === "unavailable" && <p>Subscription signup is unavailable for this account.</p>}
    </StoreShell>
  );
}
