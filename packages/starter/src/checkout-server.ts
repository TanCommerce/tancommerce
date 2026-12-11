import { defineCms, definePlugin } from "@tanstack/cms-core";
import type { CmsAuthConfig } from "@tanstack/cms-core";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { tancommerce } from "tancommerce";
import { commerce, definition, theme } from "./cms.definition.ts";
import { recoveryOptions, siteOrigin } from "./checkout-host.ts";
import { shopperOwner } from "./shopper-session.ts";
import { staffCheckoutDefinition } from "./staff-checkout.definition.ts";

export function createStorefrontCms(options: {
  dataDir: string;
  auth?: CmsAuthConfig;
  dev?: boolean;
}) {
  const origin = siteOrigin();
  return defineCms(definition, {
    ...options,
    blockTypes: [],
    plugins: [
      tancommerce({
        definition: commerce,
        resolveCartOwner: shopperOwner,
        resolveShopperKind: (request) => (shopperOwner(request) ? "guest" : undefined),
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
    storage: createPgliteStorage,
    theme,
  });
}
