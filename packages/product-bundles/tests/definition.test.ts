import { expect, it } from "vite-plus/test";
import { parseProductBundleDocument } from "../src/definition.ts";

const document = {
  currency: "USD",
  baseAmount: 0,
  components: [
    {
      key: "cup",
      productId: "cup",
      variantIds: ["cup-v"],
      min: 1,
      max: 1,
      defaultQuantity: 1,
      pricedIndividually: true,
    },
  ],
};

it("treats the CMS default zero maximum as no combined limit", () => {
  expect(parseProductBundleDocument({ ...document, minItems: 0, maxItems: 0 })).not.toHaveProperty(
    "maxItems",
  );
  expect(parseProductBundleDocument({ ...document, maxItems: 3 })).toHaveProperty("maxItems", 3);
  expect(() => parseProductBundleDocument({ ...document, maxItems: -1 })).toThrow();
});
