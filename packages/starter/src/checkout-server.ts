import { defineCms, definePlugin } from "@tanstack/cms-core";
import type { CmsAuthConfig, CmsConfig } from "@tanstack/cms-core";
import { createPostgresStorage } from "@tanstack/cms-store-postgres";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { tancommerce } from "tancommerce";
import type { TanCommerceOptions } from "tancommerce";
import { commerce, definition, theme } from "./cms.definition.ts";
import { recoveryOptions, siteOrigin } from "./checkout-host.ts";
import { shopperOwner } from "./shopper-session.ts";
import { staffCheckoutDefinition } from "./staff-checkout.definition.ts";

export function createStorefrontCms(options: {
  dataDir: string;
  connectionString?: string;
  migrationConnectionString?: string;
  auth?: CmsAuthConfig;
  dev?: boolean;
  roles?: CmsConfig["roles"];
  authorizeCheckoutRecovery?: TanCommerceOptions["authorizeCheckoutRecovery"];
}) {
  const origin = siteOrigin();
  return defineCms(definition, {
    dataDir: options.dataDir,
    auth: options.auth,
    dev: options.dev,
    roles: options.roles,
    security: origin ? { allowedOrigins: [origin] } : undefined,
    blockTypes: [],
    plugins: [
      tancommerce({
        definition: commerce,
        resolveCartOwner: shopperOwner,
        resolveShopperKind: (request) => (shopperOwner(request) ? "guest" : undefined),
        authorizeCheckoutRecovery: options.authorizeCheckoutRecovery,
        stripeCheckout: origin
          ? {
              successUrl: origin + "/checkout/result",
              cancelUrl: origin + "/checkout/result",
            }
          : undefined,
        guestOrderRecovery: recoveryOptions(),
      }),
      definePlugin({ definition: staffCheckoutDefinition, runtime: {} }),
    ],
    storage: options.connectionString
      ? createPostgresStorage({
          connectionString: options.connectionString,
          migrationConnectionString: options.migrationConnectionString,
        })
      : createPgliteStorage,
    theme,
  });
}
