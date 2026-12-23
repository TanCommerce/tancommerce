import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import {
  accessContext,
  closeStore,
  commitDocument,
  deleteDocument,
  getAs,
  publicContext,
} from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { afterEach, expect, it } from "vite-plus/test";
import { readCatalog, readCatalogProduct } from "../src/catalog.ts";
import { productCollection } from "../src/collections/index.ts";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";
import {
  duplicateGroupedMembership,
  seedGroupedCatalogFixture,
} from "./grouped-products-fixtures.ts";

let dataDir: string | undefined;
afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
});

async function startCms() {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-grouped-catalog-"));
  const definition = createTancommerceDefinition();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition })],
  });
}

it("defines an ordered protected grouped-product relation", () => {
  const typeField = productCollection.fields.find((field) => field.name === "productType");
  const groupedField = productCollection.fields.find((field) => field.name === "groupedProducts");
  expect(typeField).toMatchObject({ options: expect.arrayContaining(["grouped"]) });
  expect(groupedField).toMatchObject({
    type: "relation",
    collection: "product",
    many: true,
    access: { read: expect.anything() },
  });
});

it("projects only public simple children in the saved order and hides relation IDs from public CMS reads", async () => {
  await startCms();
  await seedGroupedCatalogFixture();
  await commitDocument("product", "group", {
    title: "Breakfast set",
    mpn: "0000000420",
    productType: "grouped",
    groupedProducts: [
      "second",
      "draft",
      "external",
      "variable",
      "no-variant",
      "legacy-simple",
      "first",
    ],
    published: true,
  });
  await commitDocument("product", "second", {
    title: "Second cup",
    mpn: "0000000202",
    productType: "simple",
    published: true,
  });
  await commitDocument("product_variant", "second-active-a", {
    product: "second",
    sku: "sku-second-active-a",
    mpn: "0000000303",
    currency: "USD",
    priceCents: 1200,
    inventory: 5,
    isActive: true,
    published: true,
  });

  const group = (await readCatalog()).find((product) => product.id === "group");
  expect(await readCatalogProduct("group")).toEqual(group);
  expect(await readCatalogProduct("draft")).toBeNull();
  expect(await readCatalogProduct("missing")).toBeNull();
  expect(group).toMatchObject({
    mpn: "0000000420",
    variants: [],
    groupedChildren: [
      {
        id: "second",
        title: "Second cup",
        mpn: "0000000202",
        variants: [{ id: "second-active-a", mpn: "0000000303" }, { id: "second-active-b" }],
      },
      { id: "legacy-simple", title: "Legacy simple cup", variants: [{ id: "legacy-active" }] },
      { id: "first", title: "First cup", variants: [{ id: "first-active" }] },
    ],
  });
  expect(JSON.stringify(group)).not.toContain("draft");
  expect(JSON.stringify(group)).not.toContain("external");
  expect(JSON.stringify(group)).not.toContain("variable");
  expect(JSON.stringify(group)).not.toContain("no-variant");

  const publicRead = await getAs(publicContext(), {
    collection: "product",
    id: "group",
    populate: false,
  });
  expect(publicRead?.doc).not.toHaveProperty("groupedProducts");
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
  const staffRead = await getAs(staff, {
    collection: "product",
    id: "group",
    populate: false,
  });
  expect(staffRead?.doc.groupedProducts).toEqual([
    "second",
    "draft",
    "external",
    "variable",
    "no-variant",
    "legacy-simple",
    "first",
  ]);
}, 30_000);

it("prevents deleting a referenced child until the merchant unlinks it", async () => {
  await startCms();
  await commitDocument("product", "child", {
    title: "Reusable child",
    productType: "simple",
    published: true,
  });
  await commitDocument("product", "group", {
    title: "Group",
    productType: "grouped",
    groupedProducts: ["child"],
    published: true,
  });
  await commitDocument("product_variant", "child-variant", {
    product: "child",
    sku: "CHILD",
    currency: "USD",
    priceCents: 1200,
    inventory: 3,
    published: true,
  });
  expect(
    (await readCatalog()).find((product) => product.id === "group")?.groupedChildren,
  ).toHaveLength(1);
  await expect(deleteDocument("product", "child")).rejects.toThrow("referenced by product/group");

  await commitDocument("product", "group", {
    title: "Group",
    productType: "grouped",
    groupedProducts: [],
    published: true,
  });
  await deleteDocument("product_variant", "child-variant");
  await deleteDocument("product", "child");
  expect((await readCatalog()).find((product) => product.id === "group")?.groupedChildren).toEqual(
    [],
  );
});

it("rejects duplicate and self-referencing group selections", async () => {
  await startCms();
  await commitDocument("product", "child", { title: "Child", published: true });
  await commitDocument("product", "group", {
    title: "Group",
    productType: "grouped",
    groupedProducts: ["child"],
    published: true,
  });
  await expect(
    commitDocument("product", "group", {
      title: "Group",
      productType: "grouped",
      groupedProducts: [...duplicateGroupedMembership],
      published: true,
    }),
  ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
  await expect(
    commitDocument("product", "group", {
      title: "Group",
      productType: "grouped",
      groupedProducts: ["group"],
      published: true,
    }),
  ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
});

it("keeps empty groups visible without manufacturing a purchasable parent variant", async () => {
  await startCms();
  await commitDocument("product", "empty-group", {
    title: "Empty group",
    productType: "grouped",
    groupedProducts: [],
    published: true,
  });
  await commitDocument("product_variant", "parent-variant", {
    product: "empty-group",
    sku: "PARENT",
    currency: "USD",
    priceCents: 1200,
    inventory: 3,
    published: true,
  });
  expect(await readCatalog()).toContainEqual(
    expect.objectContaining({
      id: "empty-group",
      variants: [],
      groupedChildren: [],
    }),
  );
});

it("applies catalog categories to the group parent rather than its child products", async () => {
  await startCms();
  await commitDocument("product_category", "group-category", {
    name: "Breakfast sets",
    published: true,
  });
  await commitDocument("product_category", "child-category", {
    name: "Cups",
    published: true,
  });
  await commitDocument("product_tag", "group-tag", { name: "Sets", published: true });
  await commitDocument("product_tag", "child-tag", { name: "Cups", published: true });
  await commitDocument("product", "child", {
    title: "Cup",
    productType: "simple",
    categories: ["child-category"],
    tags: ["child-tag"],
    published: true,
  });
  await commitDocument("product", "group", {
    title: "Breakfast set",
    productType: "grouped",
    categories: ["group-category"],
    tags: ["group-tag"],
    groupedProducts: ["child"],
    published: true,
  });
  await commitDocument("product_variant", "child-variant", {
    product: "child",
    sku: "CHILD",
    currency: "USD",
    priceCents: 1200,
    inventory: 3,
    published: true,
  });

  expect(
    (await readCatalog({ categoryId: "group-category" })).map((product) => product.id),
  ).toContain("group");
  expect(
    (await readCatalog({ categoryId: "child-category" })).map((product) => product.id),
  ).not.toContain("group");
  expect((await readCatalog({ tagId: "group-tag" })).map((product) => product.id)).toContain(
    "group",
  );
  expect((await readCatalog({ tagId: "child-tag" })).map((product) => product.id)).not.toContain(
    "group",
  );
});
