import { createFileRoute } from "@tanstack/react-router";
import { handleStripeCheckoutWebhook } from "tancommerce";
export const Route = createFileRoute("/api/stripe/webhook")({
  server: { handlers: { POST: ({ request }) => handleStripeCheckoutWebhook(request) } },
});
