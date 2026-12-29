import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it } from "vite-plus/test";
import { ProductAddOnFields } from "../src/product-add-on-fields.tsx";
import { parseAddOnForm } from "../src/product-add-ons.ts";
import {
  configureProductAddOnUploadStager,
  readAddOnCartForm,
  stageAddOnFormUploads,
} from "../src/product-add-on-uploads.server.ts";

afterEach(() => configureProductAddOnUploadStager());

it("renders and stages file selections with the authenticated owner", async () => {
  const html = renderToStaticMarkup(
    createElement(ProductAddOnFields, {
      groups: [
        {
          id: "gift",
          position: 0,
          fields: [
            {
              key: "art",
              label: "Artwork",
              type: "file",
              required: true,
              titleStyle: "label",
              maxBytes: 1024,
              mimeTypes: ["image/png"],
            },
          ],
        },
      ],
    }),
  );
  expect(html).toContain('type="file"');
  expect(html).toContain('accept="image/png"');
  const form = new FormData();
  form.set("productId", "mug");
  form.set('addOn:file:["gift","art"]', new File(["png"], "art.png", { type: "image/png" }));
  expect(await stageAddOnFormUploads(form, "owner")).toBe(false);
  const id = "a".repeat(43);
  configureProductAddOnUploadStager(async (input) => {
    expect(input).toMatchObject({
      owner: "owner",
      productId: "mug",
      groupId: "gift",
      fieldKey: "art",
    });
    return { id };
  });
  expect(await stageAddOnFormUploads(form, "owner")).toBe(true);
  expect(parseAddOnForm(form)).toEqual([{ groupId: "gift", fieldKey: "art", value: id }]);
});

it("allows empty optional uploads and rejects oversized multipart bodies", async () => {
  const form = new FormData();
  form.set('addOn:file:["gift","art"]', new File([], ""));
  expect(await stageAddOnFormUploads(form, "owner")).toBe(true);
  expect(parseAddOnForm(form)).toEqual([]);
  const large = new FormData();
  large.set("file", new File([new Uint8Array(6 * 1024 * 1024 + 1)], "large.png"));
  await expect(
    readAddOnCartForm(new Request("https://shop.example", { method: "POST", body: large })),
  ).rejects.toThrow();
});
