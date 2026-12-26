import { createFileRoute } from "@tanstack/react-router";
import { handleStarterShipmentWebhook } from "../shipment-webhooks.server.ts";

export const Route = createFileRoute("/api/shipping/webhook/$carrier")({
  server: {
    handlers: {
      POST: ({ request, params }) => handleStarterShipmentWebhook(request, params.carrier),
    },
  },
});
