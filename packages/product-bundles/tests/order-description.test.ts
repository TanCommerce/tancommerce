import { expect, it } from "vite-plus/test";
import { describeProductBundleOrderLine } from "../src/order-description.ts";

const configuration = {
  productId: "gift",
  quantity: 2,
  selection: [{ key: "cup", variantId: "cup-v", quantity: 3 }],
  key: "$parent",
};

const describe = (key: string) =>
  describeProductBundleOrderLine({ "product-bundles": { ...configuration, key } });

it("describes stored bundle identities without looking up current settings", () => {
  expect(describe("$parent")).toEqual([{ label: "Product bundle", value: "gift × 2" }]);
  expect(describe("cup")).toEqual([{ label: "Bundle component", value: "cup · 3 per bundle" }]);
  expect(describe("included")).toEqual([
    { label: "Bundle component", value: "included · included" },
  ]);
});

it("ignores unrelated configuration and handles malformed historical data", () => {
  expect(describeProductBundleOrderLine({ "product-add-ons": [] })).toEqual([]);
  expect(
    describeProductBundleOrderLine({ "product-bundles": { ...configuration, quantity: -1 } }),
  ).toEqual([{ label: "Product bundle", value: "Details unavailable" }]);
});

it("describes aggregated visible components using the stored selection", () => {
  const descriptions = describeProductBundleOrderLine({
    "product-bundles": {
      ...configuration,
      key: "cup",
      selection: [...configuration.selection, { key: "extra", variantId: "cup-v", quantity: 2 }],
    },
  });
  expect(descriptions).toEqual([{ label: "Bundle component", value: "cup, extra · 5 per bundle" }]);
});
