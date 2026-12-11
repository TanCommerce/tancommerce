import { createFileRoute } from "@tanstack/react-router";
import { addToCart } from "../checkout-host.ts";
export const Route = createFileRoute("/checkout/cart")({
  server: { handlers: { POST: ({ request }) => addToCart(request) } },
});
