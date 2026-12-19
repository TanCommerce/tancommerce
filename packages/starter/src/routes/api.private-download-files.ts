import { createFileRoute } from "@tanstack/react-router";
import { handlePrivateDownloadUpload } from "../private-download-upload.server.ts";

export const Route = createFileRoute("/api/private-download-files")({
  server: { handlers: { POST: ({ request }) => handlePrivateDownloadUpload(request) } },
});
