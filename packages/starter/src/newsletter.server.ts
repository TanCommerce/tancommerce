import { createNewsletterSignupHandler } from "tancommerce";
import type { NewsletterSignupOptions } from "tancommerce";

export type StorefrontNewsletterOptions = Pick<NewsletterSignupOptions, "admit"> & {
  subscribe: NonNullable<NewsletterSignupOptions["subscribe"]>;
};
let signup: ReturnType<typeof createNewsletterSignupHandler> | undefined;

export function configureNewsletter(
  origin: string | null | undefined,
  options?: StorefrontNewsletterOptions,
) {
  signup =
    origin && options
      ? createNewsletterSignupHandler({ ...options, origin, returnTo: "/newsletter" })
      : undefined;
}

export async function hasNewsletter() {
  await import("./cms.server.ts");
  return Boolean(signup);
}

export async function subscribeToNewsletter(request: Request) {
  await import("./cms.server.ts");
  return (
    signup?.(request) ??
    new Response("Newsletter signup is unavailable.", {
      status: 503,
      headers: { "cache-control": "private, no-store" },
    })
  );
}
