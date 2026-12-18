import type { IndexedDocumentRecord, StorageOps } from "@tanstack/cms-core/storage";
import type { Doc } from "@tanstack/cms-core";
import { expect, it } from "vite-plus/test";
import { loadPublishedProductTaxProfiles } from "../src/catalog-tax-profile.server.ts";

function productRecord(
  id: string,
  doc: Doc,
  overrides: Partial<IndexedDocumentRecord> = {},
): IndexedDocumentRecord {
  return {
    collection: "product",
    id,
    doc,
    updatedAt: "2026-12-17T00:00:00.000Z",
    published: true,
    locale: "en",
    slug: id,
    title: id,
    publishAt: null,
    unpublishAt: null,
    deletedAt: null,
    ...overrides,
  };
}

function storageWith(
  records: ReadonlyArray<IndexedDocumentRecord>,
): Pick<StorageOps, "getDocument"> {
  const byId = new Map(records.map((record) => [record.id, record]));
  return {
    async getDocument(collection, id) {
      return collection === "product" ? (byId.get(id) ?? null) : null;
    },
  };
}

it("returns tax-only profiles for published products", async () => {
  const records = [
    productRecord("mug", {
      title: "Ceramic mug",
      taxStatus: "taxable",
      taxClass: "reduced",
      sellerPrivateNotes: "must not be returned",
    }),
  ];
  const result = await loadPublishedProductTaxProfiles(["mug"], storageWith(records));

  expect([...result.values()]).toEqual([
    { productId: "mug", taxStatus: "taxable", taxClass: "reduced" },
  ]);
});

it("rejects unpublished, deleted, and malformed tax profiles", async () => {
  await expect(
    loadPublishedProductTaxProfiles(
      ["draft"],
      storageWith([productRecord("draft", {}, { published: false })]),
    ),
  ).rejects.toMatchObject({ details: { reason: "CATALOG_TAX_PROFILE_INVALID" } });

  await expect(
    loadPublishedProductTaxProfiles(
      ["deleted"],
      storageWith([productRecord("deleted", {}, { deletedAt: "2026-12-17T00:00:00.000Z" })]),
    ),
  ).rejects.toMatchObject({ details: { reason: "CATALOG_TAX_PROFILE_INVALID" } });

  await expect(
    loadPublishedProductTaxProfiles(
      ["invalid"],
      storageWith([
        productRecord("invalid", { taxStatus: "taxable", taxClass: "Untrusted Class" }),
      ]),
    ),
  ).rejects.toMatchObject({ details: { reason: "CATALOG_TAX_PROFILE_INVALID" } });
});

it("reports unavailable storage without exposing its backend message", async () => {
  const storage: Pick<StorageOps, "getDocument"> = {
    async getDocument() {
      throw new Error("private storage detail");
    },
  };

  await expect(loadPublishedProductTaxProfiles(["mug"], storage)).rejects.toMatchObject({
    code: "INTERNAL",
    details: { reason: "CATALOG_TAX_PROFILE_UNAVAILABLE" },
  });
});
