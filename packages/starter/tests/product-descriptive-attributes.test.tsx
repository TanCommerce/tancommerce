import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";
import { ProductDescriptiveAttributes } from "../src/product-descriptive-attributes.tsx";

it("renders descriptive values as a definition list", () => {
  const html = renderToStaticMarkup(
    createElement(ProductDescriptiveAttributes, {
      attributes: [
        {
          id: "material",
          name: "Material",
          terms: [
            { id: "cotton", name: "Cotton" },
            { id: "linen", name: "Linen" },
          ],
        },
      ],
    }),
  );
  expect(html).toContain("<dl");
  expect(html).toContain(">Material</dt>");
  expect(html).toContain(">Cotton, Linen</dd>");
});

it("omits the list when no descriptive values are published", () => {
  expect(
    renderToStaticMarkup(createElement(ProductDescriptiveAttributes, { attributes: [] })),
  ).toBe("");
});
