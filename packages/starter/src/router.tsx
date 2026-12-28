import { defineCms } from "@tanstack/cms-core";
import { createRouter } from "@tanstack/react-router";
import { definition, theme } from "./cms.definition.ts";
import { routeTree } from "./routeTree.gen";
import { parseStoreSearch, stringifyStoreSearch } from "./store-search.ts";

if (!import.meta.env.SSR) {
  defineCms(definition, { blockTypes: [], theme });
}

export function getRouter() {
  return createRouter({
    routeTree,
    scrollRestoration: true,
    parseSearch: parseStoreSearch,
    stringifySearch: stringifyStoreSearch,
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
