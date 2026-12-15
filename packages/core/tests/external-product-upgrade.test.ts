import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { afterEach, expect, it } from "vite-plus/test";
import { cartId } from "../src/cart-store.ts";
import { readCatalog } from "../src/catalog.ts";
import {
  cartCollection,
  productCategoryCollection,
  productCollection,
  productTagCollection,
  productVariantCollection,
} from "../src/collections/index.ts";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";

let dataDir: string | undefined;
afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
});

it("preserves existing simple products and carts when external support is added", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-external-upgrade-"));
  const externalFields = new Set([
    "externalUrl",
    "externalButtonText",
    "externalPriceEnabled",
    "externalPriceCents",
    "externalCurrency",
  ]);
  const priorProduct = {
    ...productCollection,
    fields: productCollection.fields
      .filter((field) => !externalFields.has(field.name))
      .map((field) =>
        field.name === "productType"
          ? { ...field, options: ["simple", "variable", "subscription", "digital", "bundle"] }
          : field,
      ),
  };
  defineCms(
    defineCmsDefinition({
      collections: [
        productCategoryCollection,
        productTagCollection,
        priorProduct,
        productVariantCollection,
        cartCollection,
      ],
    }),
    { blockTypes: [], dataDir, storage: createPgliteStorage },
  );
  await commitDocument("product", "mug", { title: "Mug", published: true });
  await commitDocument("product_variant", "sand", {
    product: "mug",
    sku: "SAND",
    currency: "USD",
    priceCents: 1200,
    inventory: 3,
    published: true,
  });
  await commitDocument("cart", cartId("tancommerce", "shopper"), {
    items: [
      { productId: "mug", variantId: "sand", quantity: 1, unitAmount: 1200, currency: "USD" },
    ],
    published: false,
  });
  await closeStore();
  const definition = createTancommerceDefinition({ cart: true });
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition, resolveCartOwner: () => "shopper" })],
    auth: { getUser: () => null },
  });
  expect((await readCatalog()).map(({ id }) => id)).toEqual(["mug"]);
  const response = await createCmsApiHandler()(
    new Request("https://shop.example/api/cms/v1/ops/tancommerceGetCart"),
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    result: {
      items: [
        { productId: "mug", variantId: "sand", quantity: 1, unitAmount: 1200, currency: "USD" },
      ],
    },
  });
}, 30_000);
