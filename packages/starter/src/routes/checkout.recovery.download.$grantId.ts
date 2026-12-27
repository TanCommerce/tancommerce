import { createFileRoute } from "@tanstack/react-router";
import { handleStarterRecoveredDownload } from "../recovered-download.server.ts";

export const Route = createFileRoute("/checkout/recovery/download/$grantId")({
  server: {
    handlers: {
      GET: ({ request, params }) => handleStarterRecoveredDownload(request, params.grantId),
    },
  },
});
