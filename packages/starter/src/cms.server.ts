import { createMockAuthConfig } from "@tanstack/cms-core";
import { createStorefrontCms } from "./checkout-server.ts";

const dev = import.meta.env?.DEV ?? false;

export const cms = createStorefrontCms({
  dataDir: ".data",
  connectionString: process.env.DATABASE_URL,
  migrationConnectionString: process.env.DATABASE_URL_UNPOOLED,
  dev,
  auth: dev ? createMockAuthConfig() : undefined,
});
