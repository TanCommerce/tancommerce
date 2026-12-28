import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { createTancommerceDefinition, tancommerce } from "tancommerce";
import { browseCatalog, readCatalogAttributeCounts } from "tancommerce/catalog";

const directory = await mkdtemp(join(tmpdir(), "tancommerce-collection-facets-"));
try {
  const definition = createTancommerceDefinition();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir: directory,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition })],
  });
  for (const [id, name] of [
    ["color", "Color"],
    ["size", "Size"],
  ]) {
    await commitDocument("product_attribute", id, { name, published: true });
  }
  for (const [id, attribute] of [
    ["red", "color"],
    ["blue", "color"],
    ["large", "size"],
    ["small", "size"],
  ]) {
    await commitDocument("product_attribute_term", id, { name: id, attribute, published: true });
  }
  for (const [id, color, size, inventory, published] of [
    ["red-large", "red", "large", 1, true],
    ["blue-small", "blue", "small", 0, true],
    ["red-small", "red", "small", 0, true],
    ["blue-large", "blue", "large", 1, true],
    ["hidden", "red", "small", 1, false],
  ]) {
    await commitDocument("product", id, { title: id, attributeTerms: [color, size], published });
    await commitDocument("product_variant", id + "-variant", {
      product: id,
      sku: id,
      currency: "USD",
      priceCents: 100,
      inventory,
      published: true,
    });
  }
  const selections = [
    { attributeTermIds: ["red"], filters: { availability: ["in-stock"] } },
    { attributeTermIds: ["blue"], filters: { availability: ["out-of-stock"] } },
  ];
  const results = await Promise.all(
    selections.map(async (selection) => {
      const [page, attributes] = await Promise.all([
        browseCatalog({ ...selection, page: 1, pageSize: 6, order: "title-asc" }),
        readCatalogAttributeCounts(selection),
      ]);
      return {
        ids: page.items.map(({ id }) => id),
        total: page.total,
        counts: Object.fromEntries(
          attributes.flatMap(({ terms }) => terms.map(({ id, count }) => [id, count])),
        ),
      };
    }),
  );
  assert.deepEqual(results, [
    { ids: ["red-large"], total: 1, counts: { blue: 1, red: 1, large: 1, small: 0 } },
    { ids: ["blue-small"], total: 1, counts: { blue: 1, red: 1, large: 0, small: 1 } },
  ]);
  const unknown = await browseCatalog({
    attributeTermIds: ["missing"],
    page: 1,
    pageSize: 6,
    order: "title-asc",
  });
  assert.equal(unknown.total, 0);
  process.stdout.write("Independent collection facet host verification passed.\n");
} finally {
  await closeStore();
  await rm(directory, { recursive: true, force: true });
}
