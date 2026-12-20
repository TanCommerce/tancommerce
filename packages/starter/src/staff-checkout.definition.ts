import { definePluginDefinition } from "@tanstack/cms-core/definition";
import { route } from "@tanstack/virtual-file-routes";

export const staffCheckoutDefinition = definePluginDefinition({
  name: "tancommerce-staff-checkout",
  adminNav: [
    { label: "Orders", to: "/orders" },
    { label: "Checkout recovery", to: "/checkout-recovery" },
    { label: "Payment providers", to: "/payment-providers" },
    { label: "Tax settings", to: "/tax-settings" },
    { label: "Tax rates", to: "/tax-rates" },
    { label: "Product CSV", to: "/product-csv" },
    { label: "Offline payments", to: "/offline-payments" },
    { label: "Review settings", to: "/review-settings" },
    { label: "Stock display", to: "/stock-display" },
    { label: "Stock hold", to: "/stock-hold" },
    { label: "Stock alerts", to: "/stock-alerts" },
    { label: "Stock report", to: "/stock-report" },
    { label: "Marketplace policy", to: "/marketplace-policy" },
    { label: "Marketplace recovery", to: "/marketplace-recovery" },
  ],
  adminRoutes: [
    route("/orders", "./admin.orders.tsx"),
    route("/checkout-recovery", "./admin.checkout-recovery.tsx"),
    route("/payment-providers", "./admin.payment-providers.tsx"),
    route("/tax-settings", "./admin.tax-settings.tsx"),
    route("/tax-rates", "./admin.tax-rates.tsx"),
    route("/product-csv", "./admin.product-csv.tsx"),
    route("/offline-payments", "./admin.offline-payments.tsx"),
    route("/review-settings", "./admin.review-settings.tsx"),
    route("/stock-display", "./admin.stock-display.tsx"),
    route("/stock-hold", "./admin.stock-hold.tsx"),
    route("/stock-alerts", "./admin.stock-alerts.tsx"),
    route("/stock-report", "./admin.stock-report.tsx"),
    route("/marketplace-policy", "./admin.marketplace-policy.tsx"),
    route("/marketplace-recovery", "./admin.marketplace-recovery.tsx"),
  ],
});
