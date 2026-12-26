import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import {
  accessContext,
  closeStore,
  commitDocument,
  listAs,
  publicContext,
  saveAs,
} from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { afterEach, expect, it } from "vite-plus/test";
import {
  browseCatalog,
  readCatalogAttributeCounts,
  readCatalogAttributes,
} from "../src/catalog.ts";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";

let dataDir: string | undefined;
afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
});

const counts = async (attributeTermIds: Array<string>, search?: string) =>
  Object.fromEntries(
    (await readCatalogAttributeCounts({ attributeTermIds, search })).flatMap(({ terms }) =>
      terms.map(({ id, count }) => [id, count]),
    ),
  );

it("filters published products by any selected value per attribute and all attributes", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-attributes-"));
  const definition = createTancommerceDefinition();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition })],
  });
  for (const [id, name, published] of [
    ["color", "Color", true],
    ["size", "Size", true],
    ["secret", "Secret", false],
  ] as const) {
    await commitDocument("product_attribute", id, { name, published });
  }
  for (const [id, attribute, published] of [
    ["red", "color", true],
    ["blue", "color", true],
    ["large", "size", true],
    ["small", "size", true],
    ["hidden", "color", false],
    ["secret-value", "secret", true],
  ] as const) {
    await commitDocument("product_attribute_term", id, { name: id, attribute, published });
  }
  for (const [id, attributeTerms, published] of [
    ["a", ["red", "large"], true],
    ["b", ["blue", "large"], true],
    ["c", ["red", "small"], true],
    ["draft", ["red", "large"], false],
  ] as const) {
    await commitDocument("product", id, {
      title: id,
      attributeTerms: [...attributeTerms],
      published,
    });
    await commitDocument("product_variant", id + "-variant", {
      product: id,
      sku: id,
      currency: "USD",
      priceCents: 100,
      inventory: 1,
      published: true,
    });
  }
  expect(
    (await readCatalogAttributes()).map(({ id, terms }) => [id, terms.map((term) => term.id)]),
  ).toEqual([
    ["color", ["blue", "red"]],
    ["size", ["large", "small"]],
  ]);
  expect(await counts([])).toEqual({ blue: 1, red: 2, large: 2, small: 1 });
  expect(await counts(["red", "large"])).toEqual({ blue: 1, red: 1, large: 1, small: 1 });
  expect(await counts(["red", "blue", "large"])).toEqual({ blue: 1, red: 1, large: 2, small: 1 });
  expect(await counts(["red", "red", "large"], "a")).toEqual({
    blue: 0,
    red: 1,
    large: 1,
    small: 0,
  });
  for (const id of ["hidden", "secret-value", "unknown"]) {
    expect(await counts([id])).toEqual({});
  }
  await expect(
    readCatalogAttributeCounts({ attributeTermIds: Array(101).fill("red") }),
  ).rejects.toThrow(RangeError);
  await expect(readCatalogAttributeCounts({ filters: { minRating: 0 } })).rejects.toThrow(
    RangeError,
  );
  const options = { page: 1, pageSize: 1, order: "title-asc" } as const;
  const result = await browseCatalog({ ...options, attributeTermIds: ["red", "blue", "large"] });
  expect(result).toMatchObject({ total: 2, pageCount: 2 });
  expect(result.items.map(({ id }) => id)).toEqual(["a"]);
  expect(
    (
      await browseCatalog({ ...options, page: 2, attributeTermIds: ["red", "blue", "large"] })
    ).items.map(({ id }) => id),
  ).toEqual(["b"]);
  for (const id of ["hidden", "secret-value", "unknown"]) {
    expect((await browseCatalog({ ...options, attributeTermIds: [id] })).total).toBe(0);
  }
  expect(
    JSON.stringify(await listAs(publicContext(), { collection: "product", populate: false })),
  ).not.toContain("attributeTerms");
  const staff = accessContext({
    mode: "edit",
    session: {
      isAuthenticated: true,
      isAdmin: true,
      role: "admin",
      user: { id: "staff" },
      permissions: ["content.read", "content.write", "content.publish"],
    },
  });
  await expect(
    saveAs(publicContext(), {
      collection: "product_attribute",
      id: "forged",
      doc: { name: "Forged" },
    }),
  ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  expect(
    (
      await saveAs(staff, {
        collection: "product",
        id: "a",
        doc: { attributeTerms: ["blue"] },
        publish: true,
      })
    ).doc.attributeTerms,
  ).toEqual(["blue"]);
}, 45_000);
