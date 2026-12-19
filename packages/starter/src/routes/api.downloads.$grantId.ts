import { createFileRoute } from "@tanstack/react-router";
import { handleStarterPrivateDownload } from "../private-download.server.ts";

export const Route = createFileRoute("/api/downloads/$grantId")({
  server: {
    handlers: {
      GET: ({ request, params }) => handleStarterPrivateDownload(request, params.grantId),
    },
  },
});
