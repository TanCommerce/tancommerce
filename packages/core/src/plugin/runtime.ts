import { defineEventHandler } from "@tanstack/cms-core";
import type { CmsPluginRuntime } from "@tanstack/cms-core";
import { createCartOps } from "../cart.ts";
import type { ResolveCartOwner, StripeCheckoutOptions, TanCommerceOptions } from "../types.ts";

/**
 * Runtime surface — ops and event handlers fill in across commerce phases.
 * Money-moving ops must use trusted `commitDocument` and must not stage into
 * the agent review queue. Agents/MCP should not get checkout by default.
 */
export function createTancommerceRuntime(cart?: {
  name: string;
  resolveOwner: ResolveCartOwner;
  checkout?: boolean;
  stripeCheckout?: StripeCheckoutOptions;
  resolveShopperKind?: TanCommerceOptions["resolveShopperKind"];
  authorizeCheckoutRecovery?: TanCommerceOptions["authorizeCheckoutRecovery"];
  guestOrderRecovery?: TanCommerceOptions["guestOrderRecovery"];
  validationExtensions?: TanCommerceOptions["validationExtensions"];
}): CmsPluginRuntime {
  const recovery = cart?.guestOrderRecovery;
  return {
    ops: cart
      ? createCartOps(cart.name, cart.resolveOwner, cart.checkout, cart.stripeCheckout, cart)
      : [],
    eventHandlers: recovery
      ? [
          defineEventHandler({
            id: "tancommerce.guest-order-recovery",
            on: "tancommerce.guest-order-recovery.requested",
            async run({ event }) {
              const { deliverGuestOrderRecovery } = await import("../guest-order-recovery.ts");
              await deliverGuestOrderRecovery(event.payload, recovery);
            },
          }),
        ]
      : [],
    blockTypes: [],
    fieldTypes: [],
  };
}
