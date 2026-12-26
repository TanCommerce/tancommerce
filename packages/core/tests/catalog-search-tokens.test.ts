import { expect, it } from "vite-plus/test";
import { catalogSearchTerms } from "../src/catalog-search.ts";

it("parses quoted phrases and exclusions", () => {
  expect(catalogSearchTerms('blue "coffee mug" -red -"broken handle"')).toEqual([
    { text: "blue", excluded: false },
    { text: "coffee mug", excluded: false },
    { text: "red", excluded: true },
    { text: "broken handle", excluded: true },
  ]);
});

it("handles long runs of quotes inside a search term", () => {
  const term = `x${"'".repeat(50_000)}y`;
  expect(catalogSearchTerms(term)).toEqual([{ text: term, excluded: false }]);
});
