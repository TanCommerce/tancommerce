import type { CmsPluginRuntime } from "@tanstack/cms-core";

/**
 * Runtime surface — ops and event handlers fill in across commerce phases.
 * Money-moving ops must use trusted `commitDocument` and must not stage into
 * the agent review queue. Agents/MCP should not get checkout by default.
 */
export function createTancommerceRuntime(): CmsPluginRuntime {
  return {
    ops: [],
    eventHandlers: [],
    blockTypes: [],
    fieldTypes: [],
  };
}
