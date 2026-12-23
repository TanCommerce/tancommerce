import { expect, it } from "vite-plus/test";
import { selectCrossSells } from "../src/linked-products.tsx";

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
