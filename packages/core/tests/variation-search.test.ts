import { commitDocument } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { op, staff, viewer } from "./checkout-fixture.ts";

const call = (search: string, productId?: string, token = staff) =>
  op("tancommerceSearchProductVariations", {
    token,
    method: "POST",
    input: { search, ...(productId ? { productId } : null) },
  });

it("searches variation SKU, parent title and attribute values for CMS staff", async () => {
  await commitDocument("product_attribute", "search-color", {
    name: "Color",
    slug: "color",
    published: true,
  });
  await commitDocument("product_attribute_term", "search-crimson", {
    name: "Crimson",
    slug: "crimson",
    attribute: "search-color",
    published: true,
  });
  await commitDocument("product", "search-coat", {
    title: "Winter Coat",
    productType: "variable",
    published: true,
  });
  await commitDocument("product_variant", "search-coat-crimson", {
    product: "search-coat",
    sku: "COAT-CRIMSON",
    variationAttributeTerms: ["search-crimson"],
    isActive: true,
    published: true,
  });

  expect((await call("Crimson", undefined, viewer)).status).toBe(403);
  const byTerm = await call("Crimson");
  expect(byTerm.status, await byTerm.clone().text()).toBe(200);
  expect(await byTerm.json()).toMatchObject({
    result: {
      items: [
        {
          id: "search-coat-crimson",
          productId: "search-coat",
          productTitle: "Winter Coat",
          sku: "COAT-CRIMSON",
          title: "Winter Coat — Color: Crimson",
          attributes: [{ name: "Color", value: "Crimson" }],
        },
      ],
    },
  });
  const scopedByAttribute = await call("Crimson", "search-coat");
  expect(await scopedByAttribute.json()).toMatchObject({
    result: { items: [{ id: "search-coat-crimson" }] },
  });
  const byProduct = await call("Winter");
  expect(await byProduct.json()).toMatchObject({
    result: { items: [{ id: "search-coat-crimson" }] },
  });
  const bySku = await call("COAT-CRIMSON");
  expect(await bySku.json()).toMatchObject({
    result: { items: [{ id: "search-coat-crimson" }] },
  });
});

it("excludes inactive variants and variants whose parent is unpublished or out of scope", async () => {
  await commitDocument("product", "search-visible-parent", {
    title: "Visible coat",
    productType: "variable",
    published: true,
  });
  await commitDocument("product", "search-hidden-parent", {
    title: "Hidden coat",
    productType: "variable",
    published: false,
  });
  await commitDocument("product_variant", "search-visible-variant", {
    product: "search-visible-parent",
    sku: "VISIBLE-COAT",
    isActive: true,
    published: true,
  });
  await commitDocument("product_variant", "search-inactive-variant", {
    product: "search-visible-parent",
    sku: "INACTIVE-COAT",
    isActive: false,
    published: true,
  });
  await commitDocument("product_variant", "search-hidden-variant", {
    product: "search-hidden-parent",
    sku: "HIDDEN-COAT",
    isActive: true,
    published: true,
  });

  const visible = await call("coat", "search-visible-parent");
  expect(visible.status, await visible.clone().text()).toBe(200);
  expect(await visible.json()).toMatchObject({
    result: { items: [{ id: "search-visible-variant" }] },
  });
  const hidden = await call("Hidden", "search-hidden-parent");
  expect(await hidden.json()).toMatchObject({ result: { items: [] } });
  const global = await call("coat");
  const parsed = z
    .object({ result: z.object({ items: z.array(z.object({ id: z.string() })) }) })
    .parse(await global.json());
  expect(parsed.result.items.map(({ id }) => id)).toEqual(["search-visible-variant"]);
});

it("rejects malformed variation search input", async () => {
  expect((await call(" ")).status).toBe(400);
  expect(
    (
      await op("tancommerceSearchProductVariations", {
        token: staff,
        method: "POST",
        input: { search: "coat", productId: "coat", unexpected: true },
      })
    ).status,
  ).toBe(400);
  const traversal = await call("coat", "x/../../../wp/v2/settings");
  expect(traversal.status, await traversal.clone().text()).toBe(200);
  expect(await traversal.json()).toMatchObject({ result: { items: [] } });
  const override = await call("10?_method=POST&title=x");
  expect(override.status, await override.clone().text()).toBe(200);
  expect(await override.json()).toMatchObject({ result: { items: [] } });
  const multipleProducts = await op("tancommerceSearchProductVariations", {
    token: staff,
    method: "POST",
    input: { search: "coat", productId: ["one", "two"] },
  });
  expect(multipleProducts.status).toBe(400);
});

it("bounds suggestions to the WooCommerce autocompleter page size", async () => {
  await commitDocument("product", "search-many-parent", {
    title: "Many options",
    productType: "variable",
    published: true,
  });
  for (let index = 0; index < 31; index++) {
    await commitDocument("product_variant", `search-many-${index}`, {
      product: "search-many-parent",
      sku: `MANY-${String(index).padStart(2, "0")}`,
      isActive: true,
      published: true,
    });
  }
  const response = await call("Many options");
  expect(response.status, await response.clone().text()).toBe(200);
  const result = z
    .object({ result: z.object({ items: z.array(z.object({ id: z.string() })) }) })
    .parse(await response.json());
  expect(result.result.items).toHaveLength(30);
});
