import { createFileRoute } from "@tanstack/react-router";
import { restoreAbandonedCart } from "../checkout-host.ts";

export const Route = createFileRoute("/cart/recover/redeem")({
  server: { handlers: { POST: ({ request }) => restoreAbandonedCart(request) } },
});
