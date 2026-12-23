import { expect, it } from "vite-plus/test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LinkedProducts, selectCrossSells } from "../src/linked-products.tsx";

it("omits recommendations when an older loader has no product list", () => {
  expect(renderToStaticMarkup(createElement(LinkedProducts, { title: "Related products" }))).toBe(
    "",
  );
});

it("excludes cart products and repeated cross-sells while preserving order", () => {
  expect(
    selectCrossSells(
      ["mug"],
      [
        { id: "mug", title: "Mug" },
        { id: "plate", title: "Plate" },
        { id: "plate", title: "Plate" },
        { id: "spoon", title: "Spoon" },
      ],
    ),
  ).toEqual([
    { id: "plate", title: "Plate" },
    { id: "spoon", title: "Spoon" },
  ]);
});
