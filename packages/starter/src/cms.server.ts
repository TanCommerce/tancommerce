import { createMockAuthConfig, defineCms } from "@tanstack/cms-core";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { tancommerce } from "tancommerce";
import { definition, theme } from "./cms.definition.ts";

const dev = import.meta.env?.DEV ?? false;

export const cms = defineCms(definition, {
  blockTypes: [],
  plugins: [tancommerce()],
  storage: createPgliteStorage,
  dataDir: ".data",
  theme,
  dev,
  auth: dev ? createMockAuthConfig() : undefined,
});
