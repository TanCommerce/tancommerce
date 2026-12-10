import {
  createServerEntry,
  createStartHandler,
  defaultStreamHandler,
} from "@tanstack/react-start/server";
import "./cms.server.ts";

export default createServerEntry({ fetch: createStartHandler(defaultStreamHandler) });
