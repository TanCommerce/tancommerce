import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { createTancommerceDefinition, tancommerce } from "tancommerce";
import { readCatalogAttributeCounts } from "tancommerce/catalog";
const dataDir = await mkdtemp(join(tmpdir(), "tc-consumer-db-"));
try {
  const definition = createTancommerceDefinition();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition })],
  });
  await commitDocument("product_attribute", "color", { name: "Color", published: true });
  await commitDocument("product_attribute_term", "red", {
    name: "Red",
    attribute: "color",
    published: true,
  });
  await commitDocument("product", "mug", {
    title: "Mug",
    attributeTerms: ["red"],
    published: true,
  });
  await commitDocument("product_variant", "variant", {
    product: "mug",
    sku: "MUG",
    currency: "USD",
    priceCents: 100,
    inventory: 1,
    published: true,
  });
  const counts = await readCatalogAttributeCounts({ attributeTermIds: ["red"] });
  assert.deepEqual(counts, [
    { id: "color", name: "Color", terms: [{ id: "red", name: "Red", count: 1 }] },
  ]);
  process.stdout.write("Packed consumer catalog facet verification passed\n");
} finally {
  await closeStore();
  await rm(dataDir, { recursive: true, force: true });
}
