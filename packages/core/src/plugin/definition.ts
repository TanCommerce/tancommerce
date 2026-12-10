import { definePluginDefinition } from "@tanstack/cms-core/definition";
import {
  cartCollection,
  checkoutAttemptCollection,
  tancommerceCollections,
} from "../collections/index.ts";

export const TANCOMMERCE_PLUGIN_NAME = "tancommerce";

export const tancommerceDefinition = definePluginDefinition({
  name: TANCOMMERCE_PLUGIN_NAME,
  collections: tancommerceCollections,
});

export function createTancommerceDefinition(options: { id?: string; cart?: boolean } = {}) {
  return definePluginDefinition({
    name: options.id ?? TANCOMMERCE_PLUGIN_NAME,
    collections: options.cart
      ? ([...tancommerceCollections, cartCollection, checkoutAttemptCollection] as const)
      : tancommerceCollections,
  });
}
