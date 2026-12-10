import type { CmsPluginRuntime } from "@tanstack/cms-core";
import { createCartOps } from "../cart.ts";
import type { ResolveCartOwner } from "../types.ts";

/**
 * Runtime surface — ops and event handlers fill in across commerce phases.
 * Money-moving ops must use trusted `commitDocument` and must not stage into
 * the agent review queue. Agents/MCP should not get checkout by default.
 */
export function createTancommerceRuntime(cart?: {
  name: string;
  resolveOwner: ResolveCartOwner;
  checkout?: boolean;
}): CmsPluginRuntime {
  return {
    ops: cart ? createCartOps(cart.name, cart.resolveOwner, cart.checkout) : [],
    eventHandlers: [],
    blockTypes: [],
    fieldTypes: [],
  };
}
