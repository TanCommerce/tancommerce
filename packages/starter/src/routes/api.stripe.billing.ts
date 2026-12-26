import { createFileRoute } from "@tanstack/react-router";
import { stripeBillingWebhook } from "../stripe-billing.server.ts";

export const Route = createFileRoute("/api/stripe/billing")({
  server: { handlers: { POST: ({ request }) => stripeBillingWebhook(request) } },
});
