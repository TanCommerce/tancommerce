import { createMockAuthConfig } from "@tanstack/cms-core";
import { closeStore } from "@tanstack/cms-core/server";
import { authorizeStarterOfflinePayments, createStorefrontCms } from "./checkout-server.ts";
import {
  starterOrderAdministration,
  starterOrderRefunds,
  starterPaymentExceptions,
} from "./order-administration.server.ts";

const dev = import.meta.env?.DEV ?? false;

export const cms = createStorefrontCms({
  dataDir: process.env.TANCOMMERCE_DATA_DIR ?? ".data",
  connectionString: process.env.DATABASE_URL,
  migrationConnectionString: process.env.DATABASE_URL_UNPOOLED,
  dev,
  auth: dev ? createMockAuthConfig() : undefined,
  stripePaymentElement:
    process.env.TANCOMMERCE_STRIPE_PAYMENT_ELEMENT === "true"
      ? { publishableKey: process.env.STRIPE_PUBLISHABLE_KEY?.trim() ?? "" }
      : undefined,
  offlinePayments: { authorize: authorizeStarterOfflinePayments },
  orderAdministration: starterOrderAdministration,
  orderRefunds: starterOrderRefunds,
  paymentException: starterPaymentExceptions,
});

// Nitro and Start can bundle separate CMS copies. Close the instance used by
// the storefront instead of importing a second instance in the Nitro plugin.
globalThis.__tancommerceCloseCms = closeStore;
