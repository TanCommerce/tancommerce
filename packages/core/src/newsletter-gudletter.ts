import { z } from "zod";
import type { NewsletterSignupOptions } from "./newsletter.ts";
import { readWebhookBody } from "./webhook-body.ts";

const gudLetterOrigin = "https://gudletter.com";
const requestTimeout = 5000;

export type GudLetterNewsletterOptions =
  | { mode: "subscriptions" | "contacts"; publicationId: string; apiKey: string }
  | { mode: "form"; formUrl: string };

type Subscribe = NonNullable<NewsletterSignupOptions["subscribe"]>;

const tokenFields = {
  token: z.string().trim().min(1).max(4096),
  waitMs: z.int().nonnegative().max(5000).optional(),
};
const formToken = z.object(tokenFields);
const formRetry = z.object({
  ...tokenFields,
  code: z.literal("retry"),
  waitMs: tokenFields.waitMs.unwrap(),
});

const formResponse = z.object({
  token: z.string().optional(),
  waitMs: z.number().optional(),
  code: z.string().optional(),
  ok: z.boolean().optional(),
});

async function responseJson(response: Response) {
  const body = await readWebhookBody(response, 16 * 1024);
  if (body.kind !== "ok") {
    throw new Error("GudLetter returned an invalid response.");
  }
  try {
    return formResponse.parse(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body.bytes)),
    );
  } catch {
    throw new Error("GudLetter returned an invalid response.");
  }
}

async function waitForForm(milliseconds: number) {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

function formSubscriber(formUrl: string): Subscribe {
  const url = new URL(formUrl);
  if (
    url.origin !== gudLetterOrigin ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !/^\/f\/[A-Za-z0-9_-]{1,128}(?:\/json)?\/?$/.test(url.pathname)
  ) {
    throw new TypeError("Use a GudLetter public form URL.");
  }
  url.pathname = url.pathname.replace(/\/$/, "").replace(/\/json$/, "") + "/json";

  return async ({ email }) => {
    const issued = await fetch(url, {
      headers: { accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(requestTimeout),
    });
    if (!issued.ok) {
      await issued.body?.cancel();
      throw new Error("GudLetter could not start the signup.");
    }
    const first = formToken.parse(await responseJson(issued));
    await waitForForm(Math.max(2000, first.waitMs ?? 0));
    const headers = {
      accept: "application/json",
      "content-type": "application/json",
      "idempotency-key": globalThis.crypto.randomUUID(),
    };
    const submit = (token: string) =>
      fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ email, token }),
        redirect: "error",
        signal: AbortSignal.timeout(requestTimeout),
      });
    let response = await submit(first.token);
    let body = await responseJson(response);
    if (response.status === 400) {
      const retry = formRetry.safeParse(body);
      if (retry.success) {
        await waitForForm(retry.data.waitMs);
        response = await submit(retry.data.token);
        body = await responseJson(response);
      }
    }
    if (!response.ok || !z.object({ ok: z.literal(true) }).safeParse(body).success) {
      throw new Error("GudLetter did not accept the signup.");
    }
  };
}

/** Submit newsletter consent through GudLetter's supported signup flows. */
export function createGudLetterNewsletterSubscriber(
  options: GudLetterNewsletterOptions,
): Subscribe {
  if (options.mode === "form") {
    return formSubscriber(options.formUrl);
  }
  const publicationId = z.uuid().parse(options.publicationId);
  const apiKey = options.apiKey.trim();
  if (!apiKey || /\s/u.test(apiKey)) {
    throw new TypeError("A valid GudLetter API key is required.");
  }
  const subscriptions = options.mode === "subscriptions";
  const endpoint = subscriptions
    ? gudLetterOrigin + "/api/v1/subscriptions"
    : gudLetterOrigin + "/api/v1/publications/" + publicationId + "/contacts";
  return async ({ email }) => {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        email,
        source: "website",
        ...(subscriptions ? { publicationId } : null),
      }),
      redirect: "error",
      signal: AbortSignal.timeout(requestTimeout),
    });
    await response.body?.cancel();
    if (!response.ok) {
      throw new Error("GudLetter did not accept the signup.");
    }
  };
}
