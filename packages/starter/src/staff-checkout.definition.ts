import { definePluginDefinition } from "@tanstack/cms-core/definition";
import { route } from "@tanstack/virtual-file-routes";

export const staffCheckoutDefinition = definePluginDefinition({
  name: "tancommerce-staff-checkout",
  adminNav: [
    { label: "Checkout recovery", to: "/checkout-recovery" },
    { label: "Payment providers", to: "/payment-providers" },
    { label: "Tax rates", to: "/tax-rates" },
    { label: "Marketplace policy", to: "/marketplace-policy" },
    { label: "Marketplace recovery", to: "/marketplace-recovery" },
  ],
  adminRoutes: [
    route("/checkout-recovery", "./admin.checkout-recovery.tsx"),
    route("/payment-providers", "./admin.payment-providers.tsx"),
    route("/tax-rates", "./admin.tax-rates.tsx"),
    route("/marketplace-policy", "./admin.marketplace-policy.tsx"),
    route("/marketplace-recovery", "./admin.marketplace-recovery.tsx"),
  ],
});
