import { definePluginDefinition } from "@tanstack/cms-core/definition";
import { tancommerceCollections } from "../collections/index.ts";

export const TANCOMMERCE_PLUGIN_NAME = "tancommerce";

export function createTancommerceDefinition(options: { id?: string } = {}) {
  return definePluginDefinition({
    name: options.id ?? TANCOMMERCE_PLUGIN_NAME,
    collections: tancommerceCollections,
  });
}

export const tancommerceDefinition = createTancommerceDefinition();
