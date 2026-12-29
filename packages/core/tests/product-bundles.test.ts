import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { afterEach, expect, it } from "vite-plus/test";
import { z } from "zod";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";
import { readCatalog, readCatalogProduct } from "../src/catalog.ts";
import {
  loadProductBundle,
  quoteProductBundle,
  productBundlesCms,
  productBundlesDefinition,
} from "../../product-bundles/src/index.ts";

let dataDir: string | undefined;
afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
});

async function setup() {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-bundles-"));
  const commerce = createTancommerceDefinition({ cart: true });
  defineCms(
    defineCmsDefinition({ collections: [], plugins: [commerce, productBundlesDefinition] }),
    {
      blockTypes: [],
      dataDir,
      storage: createPgliteStorage,
      plugins: [
        tancommerce({ definition: commerce, resolveCartOwner: () => "shopper" }),
        productBundlesCms(),
      ],
      auth: { getUser: () => null },
    },
  );
  await commitDocument("product", "bundle", {
    title: "Gift set",
    productType: "bundle",
    published: true,
  });
  await commitDocument("product", "cup", { title: "Cup", productType: "simple", published: true });
  await commitDocument("product", "wrap", {
    title: "Wrap",
    productType: "simple",
    published: true,
  });
  for (const id of ["bundle", "cup", "wrap"]) {
    await commitDocument("product_variant", id + "-v", {
      product: id,
      sku: id,
      currency: "USD",
      priceCents: 1000,
      inventory: 10,
      published: true,
    });
  }
}

const configuration = {
  currency: "USD",
  baseAmount: 500,
  minItems: 2,
  maxItems: 3,
  components: [
    {
      key: "cup",
      productId: "cup",
      variantIds: ["cup-v"],
      min: 1,
      max: 2,
      defaultQuantity: 1,
      pricedIndividually: true,
    },
    {
      key: "wrap",
      productId: "wrap",
      variantIds: ["wrap-v"],
      min: 1,
      max: 1,
      defaultQuantity: 1,
      pricedIndividually: false,
      visible: false,
    },
  ],
};

async function readBundle(productId: string) {
  const url = new URL("https://shop.example/api/cms/v1/ops/tancommerceGetProductBundle");
  url.searchParams.set("input", JSON.stringify({ productId }));
  return createCmsApiHandler()(new Request(url));
}

it("exposes only visible bundle settings and keeps unintegrated parents out of the catalog", async () => {
  await setup();
  await commitDocument("product_bundle", "config", {
    title: "Private",
    productId: "bundle",
    ...configuration,
  });
  const response = await readBundle("bundle");
  expect(response.status).toBe(200);
  const payload = z
    .object({
      result: z.object({ components: z.array(z.object({ key: z.string() })) }).passthrough(),
    })
    .parse(await response.json());
  expect(payload.result).toMatchObject({
    currency: "USD",
    baseAmount: 500,
    minItems: 1,
    maxItems: 2,
  });
  expect(payload.result.components).toHaveLength(1);
  expect(payload.result.components[0]?.key).toBe("cup");
  expect(JSON.stringify(payload)).not.toContain("wrap-v");
  expect(await readCatalogProduct("bundle")).toBeNull();
  expect((await readCatalog()).map(({ id }) => id)).not.toContain("bundle");
  expect((await readBundle("cup")).status).toBe(404);
});

it("fails closed for duplicate configurations and variants belonging to another product", async () => {
  await setup();
  await commitDocument("product_bundle", "config", {
    title: "Private",
    productId: "bundle",
    ...configuration,
    components: [
      { ...configuration.components[0], variantIds: ["wrap-v"] },
      configuration.components[1],
    ],
  });
  await expect(loadProductBundle("bundle")).rejects.toThrow("variant is unavailable");
  await commitDocument("product_bundle", "duplicate", {
    title: "Duplicate",
    productId: "bundle",
    ...configuration,
  });
  await expect(loadProductBundle("bundle")).rejects.toThrow("ambiguous");
  expect((await readBundle("bundle")).status).toBe(500);
});

it("quotes live component prices and rejects forged or insufficient stock selections", async () => {
  await setup();
  await commitDocument("product_bundle", "config", {
    title: "Private",
    productId: "bundle",
    ...configuration,
  });
  const selection = [{ key: "cup", variantId: "cup-v", quantity: 2 }];
  await expect(quoteProductBundle("bundle", selection, 2)).resolves.toMatchObject({
    currency: "USD",
    amount: 5000,
    stock: [
      { variantId: "cup-v", quantity: 4 },
      { variantId: "wrap-v", quantity: 2 },
    ],
  });
  await expect(quoteProductBundle("bundle", [{ ...selection[0], price: 1 }], 1)).rejects.toThrow();
  await expect(
    quoteProductBundle("bundle", [{ key: "cup", variantId: "wrap-v", quantity: 1 }], 1),
  ).rejects.toThrow();
  await expect(quoteProductBundle("bundle", selection, 6)).rejects.toThrow("insufficient stock");
  await expect(
    quoteProductBundle(
      "bundle",
      [...selection, { key: "wrap", variantId: "wrap-v", quantity: 1 }],
      1,
    ),
  ).rejects.toThrow();
});

it("returns a public quote without exposing hidden component or stock details", async () => {
  await setup();
  await commitDocument("product_bundle", "config", {
    title: "Private",
    productId: "bundle",
    ...configuration,
  });
  const url = new URL("https://shop.example/api/cms/v1/ops/tancommerceQuoteProductBundle");
  url.searchParams.set(
    "input",
    JSON.stringify({
      productId: "bundle",
      quantity: 2,
      selection: [{ key: "cup", variantId: "cup-v", quantity: 1 }],
    }),
  );
  const response = await createCmsApiHandler()(new Request(url));
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body).toMatchObject({
    result: {
      currency: "USD",
      amount: 3000,
      components: [{ key: "cup", variantId: "cup-v", quantity: 2, amount: 2000 }],
    },
  });
  expect(JSON.stringify(body)).not.toContain("wrap-v");
  expect(JSON.stringify(body)).not.toContain('"stock"');
  url.searchParams.set(
    "input",
    JSON.stringify({
      productId: "bundle",
      quantity: 2,
      selection: [{ key: "wrap", variantId: "wrap-v", quantity: 1 }],
    }),
  );
  expect((await createCmsApiHandler()(new Request(url))).status).toBe(409);
});
