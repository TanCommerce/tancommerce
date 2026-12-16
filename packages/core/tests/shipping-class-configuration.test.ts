import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import {
  closeStore,
  commitDocument,
  getAs,
  listAs,
  publicContext,
  saveAs,
} from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { afterEach, expect, it } from "vite-plus/test";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";
import { shippingClassCollection } from "../src/collections/index.ts";

let dataDir: string | undefined;

afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
    dataDir = undefined;
  }
});

it("keeps shipping-class records private and enforces unique lowercase slugs", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-shipping-classes-"));
  const definition = createTancommerceDefinition({ cart: true });
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    events: { dispatch: "manual" },
    plugins: [tancommerce({ definition, resolveCartOwner: () => null })],
  });
  await commitDocument("shipping_class", "heavy", {
    name: "Heavy",
    slug: "heavy",
    published: false,
  });

  const publicClass = await getAs(publicContext(), {
    collection: "shipping_class",
    id: "heavy",
  });
  const publicClasses = await listAs(publicContext(), { collection: "shipping_class" });
  expect(publicClass).toBeNull();
  expect(JSON.stringify(publicClasses)).not.toContain("Heavy");
  await expect(
    saveAs(publicContext(), {
      collection: "shipping_class",
      id: "public-class",
      doc: { name: "Public", slug: "public" },
    }),
  ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  await expect(
    commitDocument("shipping_class", "duplicate", {
      name: "Duplicate",
      slug: "heavy",
      published: false,
    }),
  ).rejects.toThrow();
  await expect(
    commitDocument("shipping_class", "invalid", {
      name: "Invalid",
      slug: "Heavy Class",
      published: false,
    }),
  ).rejects.toThrow();
  expect(shippingClassCollection.access?.read).toContain("admin");
  expect(shippingClassCollection.access?.create).toContain("admin");
  expect(shippingClassCollection.access?.update).toContain("admin");
}, 30_000);
