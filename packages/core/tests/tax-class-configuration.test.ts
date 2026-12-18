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
import type { IndexedDocumentRecord, StorageOps } from "@tanstack/cms-core/storage";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { afterEach, expect, it } from "vite-plus/test";
import {
  productCollection,
  taxClassCollection,
  taxRateCollection,
} from "../src/collections/index.ts";
import {
  createTancommerceDefinition,
  loadTaxClassRegistry,
  loadPublishedTaxClassSlugs,
  tancommerce,
} from "../src/index.ts";

let dataDir: string | undefined;

afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
    dataDir = undefined;
  }
});

async function setup() {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-tax-classes-"));
  const definition = createTancommerceDefinition({ cart: true });
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    events: { dispatch: "manual" },
    plugins: [tancommerce({ definition, resolveCartOwner: () => null })],
  });
}

it("uses the CMS tax-class input for products and tax rates and searches class names and slugs", () => {
  expect(productCollection.fields.find((field) => field.name === "taxClass")).toMatchObject({
    input: "taxClass",
    type: "text",
  });
  expect(taxRateCollection.fields.find((field) => field.name === "taxClass")).toMatchObject({
    input: "taxClass",
    type: "text",
  });
  expect(taxClassCollection.search).toEqual({ fields: ["name", "slug"] });
});

function storedClass(
  id: string,
  doc: IndexedDocumentRecord["doc"],
  overrides: Partial<IndexedDocumentRecord> = {},
): IndexedDocumentRecord {
  return {
    collection: taxClassCollection.name,
    id,
    doc,
    updatedAt: "2026-12-16T00:00:00.000Z",
    published: true,
    locale: "en",
    slug: null,
    title: id,
    publishAt: null,
    unpublishAt: null,
    deletedAt: null,
    ...overrides,
  };
}

it("loads published custom classes, excluding drafts and deleted rows", async () => {
  const rows = [
    storedClass("reduced", { name: "Reduced Rate", slug: "reduced-rate" }),
    storedClass("draft", { name: "Draft Rate", slug: "draft-rate" }, { published: false }),
    storedClass("deleted", { name: "Deleted Rate", slug: "deleted-rate" }, { deletedAt: "now" }),
  ];
  const requests: Array<{
    limit?: number;
    offset?: number;
    publishedOnly?: boolean;
    includeDeleted?: boolean;
  }> = [];
  const storage: Pick<StorageOps, "queryDocuments"> = {
    async queryDocuments(query) {
      requests.push(query);
      const eligible = rows.filter((row) => row.published && !row.deletedAt);
      const offset = query.offset ?? 0;
      const limit = query.limit ?? eligible.length;
      return { items: eligible.slice(offset, offset + limit), total: eligible.length };
    },
  };

  await expect(loadPublishedTaxClassSlugs(storage)).resolves.toEqual(new Set(["reduced-rate"]));
  expect(requests).toHaveLength(1);
  expect(requests[0]?.publishedOnly).toBe(false);
  expect(requests[0]?.includeDeleted).toBe(true);
});

it("distinguishes active, removed, and draft tax classes through CMS storage", async () => {
  const rows = [
    storedClass("reduced", { name: "Reduced Rate", slug: "reduced-rate" }),
    storedClass("draft", { name: "Draft Rate", slug: "draft-rate" }, { published: false }),
    storedClass("removed", { name: "Old Rate", slug: "old-rate" }, { deletedAt: "now" }),
  ];
  const requests: Array<{ includeDeleted?: boolean; publishedOnly?: boolean }> = [];
  const storage: Pick<StorageOps, "queryDocuments"> = {
    async queryDocuments(query) {
      requests.push(query);
      const eligible = rows.filter(
        (row) =>
          (query.includeDeleted || !row.deletedAt) && (!query.publishedOnly || row.published),
      );
      const offset = query.offset ?? 0;
      const limit = query.limit ?? eligible.length;
      return { items: eligible.slice(offset, offset + limit), total: eligible.length };
    },
  };

  await expect(loadTaxClassRegistry(storage)).resolves.toEqual({
    active: new Set(["reduced-rate"]),
    removed: new Set(["old-rate"]),
  });
  expect(requests[0]?.publishedOnly).toBe(false);
  expect(requests[0]?.includeDeleted).toBe(true);
});

it("fails closed for malformed or unavailable class configuration", async () => {
  const invalid: Pick<StorageOps, "queryDocuments"> = {
    async queryDocuments() {
      return { items: [storedClass("invalid", { name: "Bad", slug: "Reduced Rate" })], total: 1 };
    },
  };
  const unavailable: Pick<StorageOps, "queryDocuments"> = {
    async queryDocuments() {
      throw new Error("private database detail");
    },
  };

  await expect(loadPublishedTaxClassSlugs(invalid)).rejects.toMatchObject({
    code: "CONFLICT",
    details: { reason: "TAX_CLASS_CONFIGURATION_INVALID" },
  });
  await expect(loadPublishedTaxClassSlugs(unavailable)).rejects.toMatchObject({
    code: "INTERNAL",
    message: "Published tax classes are unavailable.",
    details: { reason: "TAX_CLASS_CONFIGURATION_UNAVAILABLE" },
  });
});

it("keeps class management staff-only and rejects invalid or duplicate class slugs", async () => {
  await setup();
  await commitDocument("tax_class", "reduced", {
    name: "Reduced Rate",
    slug: "reduced-rate",
    published: true,
  });

  const publicClass = await getAs(publicContext(), {
    collection: "tax_class",
    id: "reduced",
  });
  const publicClasses = await listAs(publicContext(), { collection: "tax_class" });
  expect(publicClass?.doc).not.toHaveProperty("name");
  expect(publicClass?.doc).not.toHaveProperty("slug");
  expect(JSON.stringify(publicClasses)).not.toContain("Reduced Rate");
  expect(JSON.stringify(publicClasses)).not.toContain("reduced-rate");
  await expect(
    saveAs(publicContext(), {
      collection: "tax_class",
      id: "public-class",
      doc: { name: "Public", slug: "public" },
    }),
  ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  await expect(
    commitDocument("tax_class", "invalid", { name: "Invalid", slug: "Reduced Rate" }),
  ).rejects.toThrow();
  await expect(
    commitDocument("tax_class", "reserved-standard", { name: "Standard", slug: "standard" }),
  ).rejects.toThrow();
  await expect(
    commitDocument("tax_class", "duplicate", {
      name: "Duplicate",
      slug: "reduced-rate",
    }),
  ).rejects.toThrow();
  await expect(
    commitDocument("tax_class", "invalid-order", {
      name: "Invalid order",
      slug: "invalid-order",
      order: -1,
    }),
  ).rejects.toThrow();
  await commitDocument("store_settings", "shipping-tax-class", {
    key: "shipping_tax_class",
    valueJson: "inherit",
    published: false,
  });
  const publicSetting = await getAs(publicContext(), {
    collection: "store_settings",
    id: "shipping-tax-class",
  });
  expect(publicSetting?.doc.valueJson).toBeUndefined();
  await expect(
    commitDocument("store_settings", "invalid-shipping-tax-class", {
      key: "shipping_tax_class",
      valueJson: "Not A Slug",
      published: false,
    }),
  ).rejects.toThrow();
  await expect(
    commitDocument("store_settings", "global-no-tax", {
      key: "shipping_tax_class",
      valueJson: "none",
      published: false,
    }),
  ).rejects.toThrow();
  await expect(
    saveAs(publicContext(), {
      collection: "store_settings",
      id: "public-shipping-tax-class",
      doc: { key: "shipping_tax_class", valueJson: "none" },
    }),
  ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  expect(taxClassCollection.access?.publish).toContain("admin");
}, 30_000);
