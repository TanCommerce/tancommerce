import { createFileRoute } from "@tanstack/react-router";
import { guestRecoveryRequest } from "../checkout-host.ts";
export const Route = createFileRoute("/checkout/recovery/request")({
  server: { handlers: { POST: ({ request }) => guestRecoveryRequest(request) } },
});
