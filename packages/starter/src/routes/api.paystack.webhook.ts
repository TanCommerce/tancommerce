import { createFileRoute } from "@tanstack/react-router";
import { handleStarterProviderWebhook } from "../provider-webhooks.server.ts";

export const Route = createFileRoute("/api/paystack/webhook")({
  server: {
    handlers: {
      POST: ({ request }) => handleStarterProviderWebhook(request, "paystack"),
    },
  },
});
