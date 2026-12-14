import type { ProviderPaymentWebhookOptions } from "./index.ts";
import { ingestProviderEvent } from "./provider-event.ts";
import { processProviderEvent } from "./provider-payment-recovery.ts";
import { readWebhookBody } from "./webhook-body.ts";

export async function handleProviderPaymentWebhook(
  request: Request,
  options: ProviderPaymentWebhookOptions,
): Promise<Response> {
  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { allow: "POST" } });
  }
  try {
    if (!options.secret) {
      return new Response(null, { status: 503 });
    }
    const signatureHeader = request.headers.get(options.signatureHeaderName);
    if (!signatureHeader) {
      return new Response(null, { status: 400 });
    }
    if (options.admit) {
      const decision = await options.admit(request);
      if (decision.allowed !== true) {
        const headers = new Headers();
        const seconds = decision.retryAfterSeconds;
        if (typeof seconds === "number" && Number.isSafeInteger(seconds) && seconds > 0) {
          headers.set("retry-after", String(Math.min(seconds, 86_400)));
        }
        return new Response(null, { status: 503, headers });
      }
    }
    const body = await readWebhookBody(request);
    if (body.kind === "too_large") {
      return new Response(null, { status: 413 });
    }
    if (body.kind === "invalid") {
      return new Response(null, { status: 400 });
    }
    const event = await ingestProviderEvent({
      registry: options.registry,
      scope: options.scope,
      providerId: options.providerId,
      rawBody: body.bytes,
      signatureHeader,
      headers: request.headers,
      secret: options.secret,
    });
    if (event.status !== "recorded") {
      return new Response(null, { status: event.status === "invalid" ? 401 : 413 });
    }
    const result = await processProviderEvent({
      eventId: event.eventId,
      scope: options.scope,
      providerId: options.providerId,
      eventTypes: options.eventTypes,
      verify: options.verify,
      retryAfterMs: options.retryAfterMs,
      disputeReader: options.disputeReader,
    });
    const processed =
      result === "processed" || (typeof result === "object" && result.status === "processed");
    return new Response(null, { status: processed ? 200 : 503 });
  } catch {
    return new Response(null, { status: 503 });
  }
}
