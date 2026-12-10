import { afterEach, expect, it } from "vite-plus/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineCms } from "@tanstack/cms-core";
import { closeStore, commitDocument, listAs, publicContext } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { tancommerce } from "tancommerce";
import { readCatalog } from "tancommerce/catalog";
import { definition } from "../src/cms.definition.ts";

let dataDir: string | undefined;

afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
});

it("shows public variants with their stored prices and hides drafts and inactive variants", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-test-"));
  defineCms(definition, {
    blockTypes: [],
    plugins: [tancommerce()],
    storage: createPgliteStorage,
    dataDir,
  });
  await commitDocument("product", "kettle", { title: "Pour-over kettle", published: true });
  await commitDocument("product", "hidden", { title: "Draft", published: false });

  const variant = { product: "kettle", priceCents: 8500, currency: "USD", inventory: 4 };
  await commitDocument("product_variant", "blue", { ...variant, sku: "BLUE", published: true });
  await commitDocument("product_variant", "red", {
    ...variant,
    sku: "RED",
    inventory: 0,
    published: true,
  });
  await commitDocument("product_variant", "draft", { ...variant, sku: "DRAFT", published: false });
  await commitDocument("product_variant", "disabled", {
    ...variant,
    sku: "DISABLED",
    isActive: false,
    published: true,
  });
  await commitDocument("product_variant", "draft-parent", {
    ...variant,
    sku: "HIDDEN",
    product: "hidden",
    published: true,
  });

  const result = await readCatalog();
  expect(result.map(({ title }) => title)).toEqual(["Pour-over kettle"]);
  expect(result[0]?.variants).toEqual(
    expect.arrayContaining([
      { id: "blue", sku: "BLUE", price: { amount: 8500, currency: "USD" }, inStock: true },
      { id: "red", sku: "RED", price: { amount: 8500, currency: "USD" }, inStock: false },
    ]),
  );
  expect(result[0]?.variants).toHaveLength(2);
  await expect(listAs(publicContext(), { collection: "order" })).resolves.toMatchObject({
    items: [],
  });
  await expect(listAs(publicContext(), { collection: "cart" })).resolves.toMatchObject({
    items: [],
  });
}, 20_000);
