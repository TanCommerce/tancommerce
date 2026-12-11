import { definePluginDefinition } from "@tanstack/cms-core/definition";
import { route } from "@tanstack/virtual-file-routes";

export const staffCheckoutDefinition = definePluginDefinition({
  name: "tancommerce-staff-checkout",
  adminNav: [{ label: "Checkout recovery", to: "/checkout-recovery" }],
  adminRoutes: [route("/checkout-recovery", "./admin.checkout-recovery.tsx")],
});
