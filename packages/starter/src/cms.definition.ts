import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { createTancommerceDefinition } from "tancommerce/definition";
import type { CheckoutRecoveryOps } from "tancommerce";
import { staffCheckoutDefinition } from "./staff-checkout.definition.ts";

export const commerce = createTancommerceDefinition({ cart: true });
export const definition = defineCmsDefinition({
  collections: [],
  admin: { basePath: "/admin" },
  plugins: [commerce, staffCheckoutDefinition],
});
export { theme } from "./cms.catalog.ts";

declare module "@tanstack/cms-core" {
  interface Register {
    cms: typeof definition.config & { ops: CheckoutRecoveryOps };
  }
}
