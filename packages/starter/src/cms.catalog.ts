import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { tancommerceDefinition } from "tancommerce/definition";

export const definition = defineCmsDefinition({
  collections: [],
  admin: { basePath: "/admin" },
  plugins: [tancommerceDefinition],
});

export const theme = { name: "TanCommerce" };
