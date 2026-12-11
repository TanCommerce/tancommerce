import {
  createServerEntry,
  createStartHandler,
  defaultStreamHandler,
} from "@tanstack/react-start/server";
const handleRequest = createStartHandler(defaultStreamHandler);

export default createServerEntry({
  async fetch(request) {
    await import("./cms.server.ts");
    return handleRequest(request);
  },
});
