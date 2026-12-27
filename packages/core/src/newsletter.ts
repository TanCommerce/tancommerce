import { z } from "zod";
import { readWebhookBody } from "./webhook-body.ts";

export type NewsletterSignupOptions = {
  /** Canonical storefront origin, supplied by server configuration. */
  origin: string;
  /** Fixed same-origin page used for native-form status feedback. */
  returnTo?: string;
  /** Host admission check, such as storefront rate limiting. */
  admit: (request: Request) => boolean | Promise<boolean>;
  /** The provider owns subscription deduplication and email confirmation. */
  subscribe?: (input: { email: string }) => Promise<void>;
};

const signup = z.object({
  email: z.string().trim().pipe(z.email().max(254)),
  consent: z.union([z.literal(true), z.literal("on")]),
  website: z.string().optional(),
});
const privateHeaders = { "cache-control": "private, no-store" };
const accepted = { status: "accepted" } as const;

export function createNewsletterSignupHandler(options: NewsletterSignupOptions) {
  const storefront = new URL(options.origin);
  if (
    !["https:", "http:"].includes(storefront.protocol) ||
    storefront.username ||
    storefront.password
  ) {
    throw new TypeError("Newsletter signup requires an HTTP storefront origin.");
  }
  const { origin } = storefront;
  const returnTo = options.returnTo ? new URL(options.returnTo, origin) : null;
  if (returnTo && (returnTo.origin !== origin || returnTo.username || returnTo.password)) {
    throw new TypeError("Newsletter return URL must be on the storefront origin.");
  }

  return async (request: Request): Promise<Response> => {
    if (request.method !== "POST") {
      return new Response(null, { status: 405, headers: { ...privateHeaders, allow: "POST" } });
    }
    if (request.headers.get("origin") !== origin) {
      return Response.json({ status: "forbidden" }, { status: 403, headers: privateHeaders });
    }
    const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    const form = type === "application/x-www-form-urlencoded";
    if (!form && type !== "application/json") {
      return Response.json({ status: "unsupported" }, { status: 415, headers: privateHeaders });
    }

    function respond(status: number, result: "accepted" | "invalid" | "unavailable" | "limited") {
      if (form && returnTo && (status === 202 || status === 400)) {
        const location = new URL(returnTo);
        location.searchParams.set("newsletter", result);
        return new Response(null, {
          status: 303,
          headers: { ...privateHeaders, location: location.toString() },
        });
      }
      return Response.json(result === "accepted" ? accepted : { status: result }, {
        status,
        headers: privateHeaders,
      });
    }

    if (!options.subscribe) {
      return respond(503, "unavailable");
    }
    try {
      if (!(await options.admit(request))) {
        return respond(429, "limited");
      }
    } catch {
      return respond(503, "unavailable");
    }
    const payload = await readWebhookBody(request, 4096);
    if (payload.kind !== "ok") {
      return respond(payload.kind === "too_large" ? 413 : 400, "invalid");
    }

    let input: unknown;
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(payload.bytes);
      input = form ? Object.fromEntries(new URLSearchParams(text)) : JSON.parse(text);
    } catch {
      return respond(400, "invalid");
    }
    const trap = z.object({ website: z.string().optional() }).safeParse(input);
    if (trap.data?.website) {
      return respond(202, "accepted");
    }
    const result = signup.safeParse(input);
    if (!result.success) {
      return respond(400, "invalid");
    }
    try {
      await options.subscribe({ email: result.data.email });
      return respond(202, "accepted");
    } catch {
      return respond(503, "unavailable");
    }
  };
}

/** Adapt a host-configured HTTPS endpoint to the signup handler's provider contract. */
export function createNewsletterWebhookSubscriber(options: {
  endpoint: string;
  bearerToken?: string;
}): NonNullable<NewsletterSignupOptions["subscribe"]> {
  const endpoint = new URL(options.endpoint);
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.hash) {
    throw new TypeError(
      "Newsletter webhook requires an HTTPS endpoint without embedded credentials.",
    );
  }
  const headers = new Headers({ "content-type": "application/json" });
  if (options.bearerToken) {
    headers.set("authorization", `Bearer ${options.bearerToken}`);
  }
  return async ({ email }) => {
    const response = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({ email }),
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    await response.body?.cancel();
    if (!response.ok) {
      throw new Error("Newsletter provider did not accept the signup.");
    }
  };
}
