import {
  describeProductBundleOrderLine,
  productBundlesCms,
  productBundlesCheckout,
} from "@tancommerce/product-bundles";
import {
  describeProductAddOnOrderLine,
  productAddOnsCms,
  productAddOnsPricing,
} from "@tancommerce/product-add-ons";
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
  ...(process.env.TANCOMMERCE_PRODUCT_ADD_ONS === "true"
    ? { itemPricingExtensions: [productAddOnsPricing()] }
    : null),
  ...(process.env.TANCOMMERCE_PRODUCT_BUNDLES === "true"
    ? { cartBundles: productBundlesCheckout() }
    : null),
  commercePlugins: [
    ...(process.env.TANCOMMERCE_PRODUCT_ADD_ONS === "true" ? [productAddOnsCms()] : []),
    ...(process.env.TANCOMMERCE_PRODUCT_BUNDLES === "true" ? [productBundlesCms()] : []),
  ],
  saveForLater: process.env.TANCOMMERCE_SAVE_FOR_LATER === "true",
  auth: dev ? createMockAuthConfig() : undefined,
  offlinePayments: { authorize: authorizeStarterOfflinePayments },
  orderAdministration: {
    ...starterOrderAdministration,
    // Historical orders remain readable when new extension sales are disabled.
    describeOrderLine: (configuration) => [
      ...describeProductAddOnOrderLine(configuration),
      ...describeProductBundleOrderLine(configuration),
    ],
  },
  orderRefunds: starterOrderRefunds,
  paymentException: starterPaymentExceptions,
});

// Nitro and Start can bundle separate CMS copies. Close the instance used by
// the storefront instead of importing a second instance in the Nitro plugin.
globalThis.__tancommerceCloseCms = closeStore;
