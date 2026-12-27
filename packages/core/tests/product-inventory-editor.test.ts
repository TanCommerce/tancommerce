import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { accessContext, closeStore, publicContext, getAs, saveAs } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { afterEach, expect, it } from "vite-plus/test";
import { loadCatalogSelection } from "../src/cart-store.ts";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";

let dataDir: string | undefined;
afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
});

it("lets staff manage variant stock and rejects public or invalid inventory edits", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-inventory-editor-"));
  const definition = createTancommerceDefinition();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition })],
  });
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
  await saveAs(staff, {
    collection: "product",
    id: "mug",
    doc: { title: "Mug", soldIndividually: true, published: true },
    publish: true,
  });
  const variant = {
    collection: "product_variant",
    id: "blue",
    doc: {
      product: "mug",
      sku: "MUG-BLUE",
      currency: "USD",
      priceCents: 1000,
      trackInventory: true,
      inventory: 2,
      published: true,
    },
    publish: true,
  };
  await saveAs(staff, variant);
  await expect(
    saveAs(publicContext(), { ...variant, doc: { inventory: 99 } }),
  ).rejects.toMatchObject({
    code: "UNAUTHORIZED",
  });
  await expect(saveAs(staff, { ...variant, doc: { inventory: -1 } })).rejects.toThrow();
  await expect(saveAs(staff, { ...variant, doc: { inventory: 1.5 } })).rejects.toThrow();
  await expect(saveAs(staff, { ...variant, doc: { stockStatus: "unknown" } })).rejects.toThrow();
  await expect(saveAs(staff, { ...variant, doc: { trackInventory: "false" } })).rejects.toThrow();
  await expect(loadCatalogSelection("blue", 1)).resolves.toMatchObject({
    inventory: 2,
    soldIndividually: true,
  });
  const publicVariant = await getAs(publicContext(), { collection: "product_variant", id: "blue" });
  expect(JSON.stringify(publicVariant)).not.toContain('"inventory"');
  await saveAs(staff, { ...variant, doc: { sku: "MUG-BLUE-UPDATED", inventory: 0 } });
  await expect(loadCatalogSelection("blue", 1)).rejects.toMatchObject({ code: "CONFLICT" });
  await saveAs(staff, { ...variant, doc: { backorders: "notify" } });
  await expect(loadCatalogSelection("blue", 1)).resolves.toMatchObject({
    inventory: 0,
    backorders: "notify",
  });
  await saveAs(staff, {
    ...variant,
    doc: { trackInventory: false, backorders: "no", stockStatus: "out_of_stock" },
  });
  await expect(loadCatalogSelection("blue", 1)).rejects.toMatchObject({ code: "CONFLICT" });
  await saveAs(staff, { ...variant, doc: { stockStatus: "on_backorder" } });
  await expect(loadCatalogSelection("blue", 1)).resolves.toMatchObject({ inventory: null });
}, 45_000);
