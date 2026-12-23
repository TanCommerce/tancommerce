import { defineCms } from "@tanstack/cms-core";
import { createRouter } from "@tanstack/react-router";
import { definition, theme } from "./cms.definition.ts";
import { routeTree } from "./routeTree.gen";
import { parseCatalogSearch } from "./catalog-taxonomy-state.ts";

if (!import.meta.env.SSR) {
  defineCms(definition, { blockTypes: [], theme });
}

export function getRouter() {
  return createRouter({ routeTree, scrollRestoration: true, parseSearch: parseCatalogSearch });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
