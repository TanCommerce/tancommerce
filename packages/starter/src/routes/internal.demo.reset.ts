import { createFileRoute } from "@tanstack/react-router";
import { handleDemoInventoryReset } from "../demo-inventory.ts";

export const Route = createFileRoute("/internal/demo/reset")({
  server: { handlers: { POST: ({ request }) => handleDemoInventoryReset(request) } },
});
