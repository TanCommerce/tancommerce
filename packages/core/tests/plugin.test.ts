import { expect, it } from "vite-plus/test";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";
import { tancommerceDefinition } from "../src/definition.ts";

it("registers the catalog through the upstream definition and runtime APIs", () => {
  const definition = defineCmsDefinition({ collections: [], plugins: [tancommerceDefinition] });
  const plugin = tancommerce();
  expect(definition.collections().map(({ name }) => name)).toEqual(["product", "product_variant"]);
  expect(
    defineCms(definition, { blockTypes: [], plugins: [plugin] }).collections.product?.name,
  ).toBe("product");
  expect(plugin.ops).toEqual([]);
});

it("allows overriding the plugin id", () => {
  expect(tancommerce({ id: "store-eu" }).definition?.name).toBe("store-eu");
});

it("requires both cart definition and shopper resolver to enable carts", () => {
  const definition = createTancommerceDefinition({ cart: true });
  const message =
    "Enable cart in the TanCommerce definition and provide resolveCartOwner together.";
  expect(() => tancommerce({ definition })).toThrow(message);
  expect(() => tancommerce({ resolveCartOwner: () => null })).toThrow(message);
});
