// Injected only into the disposable candidate smoke process; never included in generated apps.
const realFetch = globalThis.fetch;
let session;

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
    return Response.json({ id: "acct_generated_fixture", object: "account" });
  }
  if (url.pathname === "/v1/checkout/sessions" && request.method === "POST") {
    if (session) {
      throw new Error("A retry attempted to create a second session");
    }
    const form = new URLSearchParams(await request.text());
    if (form.get("line_items[0][price_data][unit_amount]") !== "2900") {
      throw new Error("Stripe was not sent the server-reviewed total");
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
    return Response.json(session);
  }
  throw new Error(`Unexpected Stripe fixture request: ${request.method} ${url.pathname}`);
};
