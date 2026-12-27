import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { Button } from "../components/ui/button.tsx";
import { StoreShell } from "../store-shell.tsx";
import "./storefront.css";

const status = z.object({
  newsletter: z.enum(["accepted", "invalid"]).optional().catch(undefined),
});
const load = createServerFn({ method: "GET" }).handler(async () => {
  const { hasNewsletter } = await import("../newsletter.server.ts");
  return hasNewsletter();
});

export const Route = createFileRoute("/newsletter")({
  validateSearch: status,
  loader: () => load(),
  headers: () => ({ "cache-control": "private, no-store" }),
  head: () => ({ meta: [{ title: "Newsletter" }] }),
  component: NewsletterPage,
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { subscribeToNewsletter } = await import("../newsletter.server.ts");
        return subscribeToNewsletter(request);
      },
    },
  },
});

function NewsletterPage() {
  const available = Route.useLoaderData();
  const { newsletter } = Route.useSearch();
  return (
    <StoreShell>
      <section className="mx-auto max-w-lg py-16" aria-labelledby="newsletter-heading">
        <h1 id="newsletter-heading" className="text-3xl font-semibold tracking-tight">
          Newsletter
        </h1>
        {!available ? (
          <p>Newsletter signup is unavailable.</p>
        ) : (
          <>
            {newsletter === "accepted" && (
              <p role="status">
                Signup request received. Check your inbox for any confirmation instructions.
              </p>
            )}
            {newsletter === "invalid" && (
              <p role="alert">
                Enter a valid email address and confirm that you want the newsletter.
              </p>
            )}
            <form
              method="post"
              action="/newsletter"
              className="mt-6 flex flex-col items-start gap-4"
            >
              <label className="flex w-full flex-col gap-2">
                Email address
                <input
                  name="email"
                  type="email"
                  autoComplete="email"
                  maxLength={254}
                  required
                  className="rounded-md border border-border px-3 py-2"
                />
              </label>
              <label className="flex items-start gap-2">
                <input name="consent" type="checkbox" required className="mt-1" />
                I want to receive the store newsletter.
              </label>
              <label hidden>
                Leave blank
                <input name="website" tabIndex={-1} autoComplete="off" />
              </label>
              <Button type="submit">Subscribe</Button>
            </form>
          </>
        )}
      </section>
    </StoreShell>
  );
}
