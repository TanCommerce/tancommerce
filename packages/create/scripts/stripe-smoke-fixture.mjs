// Injected only into the disposable candidate smoke process; never included in generated apps.
import { readFileSync } from "node:fs";

const realFetch = globalThis.fetch;
const realNow = Date.now;
if (process.env.TANCOMMERCE_SMOKE_CLOCK) {
  Date.now = () => {
    try {
      return realNow() + Number(readFileSync(process.env.TANCOMMERCE_SMOKE_CLOCK, "utf8"));
    } catch {
      return realNow();
    }
  };
}
let session;
let sessionReads = 0;
let captureUnavailable = true;

globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (url.origin !== "https://api.stripe.com") {
    return realFetch(input, init);
  }
  if (request.headers.get("authorization") !== "Bearer sk_test_generated_fixture") {
    throw new Error("Unexpected Stripe fixture credentials");
  }
  if (url.pathname === "/v1/account" && request.method === "GET") {
    return Response.json({ id: "acct_generatedfixture", object: "account" });
  }
  if (url.pathname === "/v1/checkout/sessions" && request.method === "POST") {
    if (session) {
      throw new Error("A retry attempted to create a second session");
    }
    const form = new URLSearchParams(await request.text());
    if (form.get("line_items[0][price_data][unit_amount]") !== "2900") {
      throw new Error("Stripe was not sent the server-reviewed total");
    }
    if (
      form.get("customer_email") !== (process.env.TANCOMMERCE_SMOKE_EMAIL || "shopper@example.test")
    ) {
      throw new Error("Stripe was not sent the shopper email");
    }
    session = {
      id: "cs_test_generatedfixture",
      mode: form.get("mode"),
      status: "open",
      livemode: false,
      expires_at: Number(form.get("expires_at")),
      amount_total: Number(form.get("line_items[0][price_data][unit_amount]")),
      currency: form.get("line_items[0][price_data][currency]"),
      metadata: { checkoutAttemptId: form.get("metadata[checkoutAttemptId]") },
      url: "https://checkout.stripe.com/c/pay/cs_test_generatedfixture",
    };
    return Response.json(session);
  }
  if (url.pathname === `/v1/checkout/sessions/${session?.id}` && request.method === "GET") {
    sessionReads += 1;
    if (sessionReads === 1) {
      return Response.json(session);
    }
    return Response.json({
      ...session,
      status: "complete",
      payment_status: "paid",
      payment_intent: "pi_generatedfixture",
      customer_details: { email: process.env.TANCOMMERCE_SMOKE_EMAIL || "shopper@example.test" },
    });
  }
  if (url.pathname === "/v1/payment_intents/pi_generatedfixture" && request.method === "GET") {
    if (captureUnavailable) {
      captureUnavailable = false;
      return Response.json(
        { error: { message: "Temporary capture lookup failure" } },
        { status: 503, headers: { "stripe-should-retry": "false" } },
      );
    }
    return Response.json({
      id: "pi_generatedfixture",
      status: "succeeded",
      amount_received: 2900,
      currency: "usd",
      livemode: false,
    });
  }
  throw new Error(`Unexpected Stripe fixture request: ${request.method} ${url.pathname}`);
};
