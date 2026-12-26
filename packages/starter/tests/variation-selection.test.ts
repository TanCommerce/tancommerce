import { commitDocument } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { addToCart } from "../src/checkout-host.ts";
import { cmsOperation, origin } from "./checkout-host-fixture.ts";

function post(terms: Array<string>, requestOrigin = origin) {
  const body = new URLSearchParams({ productId: "shirt", quantity: "2" });
  for (const term of terms) {
    body.append("attributeTermId", term);
  }
  return addToCart(
    new Request(origin + "/checkout/cart", {
      method: "POST",
      headers: { origin: requestOrigin },
      body,
    }),
  );
}

it("resolves exact selections on the server before adding a cart item", async () => {
  await commitDocument("product_attribute", "color", { name: "Color", published: true });
  await commitDocument("product_attribute_term", "red", {
    name: "Red",
    attribute: "color",
    published: true,
  });
  await commitDocument("product", "shirt", {
    title: "Shirt",
    productType: "variable",
    attributeTerms: ["red"],
    published: true,
  });
  await commitDocument("product_variant", "red-shirt", {
    product: "shirt",
    sku: "RED",
    variationAttributeTerms: ["red"],
    priceCents: 100,
    currency: "USD",
    inventory: 5,
    published: true,
  });
  expect((await post(["red"], "https://other.example")).status).toBe(403);
  expect((await post(["unknown"])).status).toBe(409);
  expect((await post(["red", "red"])).status).toBe(409);
  const response = await post(["red"]);
  expect(response.status).toBe(303);
  const cookie = response.headers.get("set-cookie")?.split(";")[0] ?? "";
  const cart = await cmsOperation("tancommerceGetCart", {}, cookie);
  expect(await cart.json()).toMatchObject({
    result: { items: [{ variantId: "red-shirt", quantity: 2, unitAmount: 100 }] },
  });
});

it("saves wildcard selections with the server-resolved variant", async () => {
  await commitDocument("product_attribute", "size", { name: "Size", published: true });
  await commitDocument("product_attribute_term", "large", {
    name: "Large",
    attribute: "size",
    published: true,
  });
  await commitDocument("product", "shirt", {
    title: "Shirt",
    productType: "variable",
    attributeTerms: ["large"],
    published: true,
  });
  await commitDocument("product_variant", "any-shirt", {
    product: "shirt",
    sku: "ANY",
    variationAttributeTerms: [],
    variationAnyAttributes: ["size"],
    priceCents: 100,
    currency: "USD",
    inventory: 5,
    published: true,
  });
  const response = await post(["large"]);
  expect(response.status).toBe(303);
  const cookie = response.headers.get("set-cookie")?.split(";")[0] ?? "";
  const cart = await cmsOperation("tancommerceGetCart", {}, cookie);
  expect(await cart.json()).toMatchObject({
    result: { items: [{ variantId: "any-shirt", attributeTermIds: ["large"], quantity: 2 }] },
  });
});
