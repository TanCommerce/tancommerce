/** Only signed provider callbacks bypass storefront visibility. Their handlers verify signatures. */
export function isProviderCallback(request: Request) {
  if (request.method !== "POST") {
    return false;
  }
  const path = new URL(request.url).pathname;
  return (
    [
      "/api/stripe/webhook",
      "/api/stripe/billing",
      "/api/paystack/webhook",
      "/api/flutterwave/webhook",
    ].includes(path) || /^\/api\/shipping\/webhook\/[a-zA-Z0-9_-]+$/.test(path)
  );
}
