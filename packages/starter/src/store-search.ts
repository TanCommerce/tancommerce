import { defaultStringifySearch } from "@tanstack/react-router";
import { parseCatalogSearch } from "./catalog-taxonomy-state.ts";

export function parseStoreSearch(search: string) {
  const params = new URLSearchParams(search);
  const minTotal = params.get("minTotal");
  const maxTotal = params.get("maxTotal");
  return {
    ...parseCatalogSearch(search),
    ...(minTotal === null ? null : { minTotal }),
    ...(maxTotal === null ? null : { maxTotal }),
  };
}

export function stringifyStoreSearch(search: Parameters<typeof defaultStringifySearch>[0]) {
  const { minTotal, maxTotal, ...rest } = search;
  const base = defaultStringifySearch(rest);
  const totals = [];
  if (typeof minTotal === "string") {
    totals.push(`minTotal=${encodeURIComponent(minTotal)}`);
  }
  if (typeof maxTotal === "string") {
    totals.push(`maxTotal=${encodeURIComponent(maxTotal)}`);
  }
  return totals.length ? `${base}${base ? "&" : "?"}${totals.join("&")}` : base;
}
