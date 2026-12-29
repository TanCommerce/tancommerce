import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/admin/order-attachment")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const { handleOrderAttachment } = await import("../order-attachment.server.ts");
        return handleOrderAttachment(request);
      },
    },
  },
});
