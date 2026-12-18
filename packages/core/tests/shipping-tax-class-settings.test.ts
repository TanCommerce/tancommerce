import type { IndexedDocumentRecord, StorageOps } from "@tanstack/cms-core/storage";
import { expect, it } from "vite-plus/test";
import { loadStoreShippingTaxClassPolicy } from "../src/shipping-tax-class.server.ts";

function record(
  collection: string,
  id: string,
  doc: IndexedDocumentRecord["doc"],
  overrides: Partial<IndexedDocumentRecord> = {},
): IndexedDocumentRecord {
  return {
    collection,
    id,
    doc: { ...doc, _revision: 1 },
    updatedAt: "2026-12-17T00:00:00.000Z",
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

function storageWith(input: {
  setting?: IndexedDocumentRecord | null;
  classes?: ReadonlyArray<IndexedDocumentRecord>;
}): Pick<StorageOps, "getDocument" | "queryDocuments"> {
  return {
    async getDocument(collection, id) {
      return collection === "store_settings" && id === "shipping-tax-class"
        ? (input.setting ?? null)
        : null;
    },
    async queryDocuments(query) {
      const rows = (input.classes ?? []).filter(
        (row) =>
          row.collection === query.collections[0] &&
          row.published &&
          (!row.deletedAt || query.includeDeleted),
      );
      const offset = query.offset ?? 0;
      const limit = query.limit ?? rows.length;
      return { items: rows.slice(offset, offset + limit), total: rows.length };
    },
  };
}

it("defaults to inherited shipping tax and orders eligible classes by staff priority", async () => {
  const classes = [
    record("tax_class", "later", { name: "Reduced Rate", slug: "reduced-rate", order: 20 }),
    record("tax_class", "first", { name: "Zero Rate", slug: "zero-rate", order: 10 }),
    record(
      "tax_class",
      "draft",
      { name: "Draft Rate", slug: "draft-rate", order: 0 },
      { published: false },
    ),
  ];
  const storage = storageWith({
    setting: record("store_settings", "shipping-tax-class", {
      key: "shipping_tax_class",
      valueJson: "inherit",
    }),
    classes,
  });

  await expect(loadStoreShippingTaxClassPolicy(storage)).resolves.toMatchObject({
    policy: { mode: "inherit", classOrder: ["zero-rate", "reduced-rate"] },
  });
});

it("defaults legacy stores to inheritance and supports an explicit class or no shipping tax", async () => {
  const classes = [
    record("tax_class", "reduced", { name: "Reduced Rate", slug: "reduced-rate", order: 10 }),
  ];
  await expect(loadStoreShippingTaxClassPolicy(storageWith({ classes }))).resolves.toMatchObject({
    policy: { mode: "inherit", classOrder: ["reduced-rate"] },
  });
  await expect(
    loadStoreShippingTaxClassPolicy({
      ...storageWith({
        classes,
        setting: record("store_settings", "shipping-tax-class", {
          key: "shipping_tax_class",
          valueJson: "class:reduced-rate",
        }),
      }),
    }),
  ).resolves.toMatchObject({ policy: { mode: "class", slug: "reduced-rate" } });
  await expect(
    loadStoreShippingTaxClassPolicy(
      storageWith({
        classes,
        setting: record("store_settings", "shipping-tax-class", {
          key: "shipping_tax_class",
          valueJson: "standard",
        }),
      }),
    ),
  ).resolves.toMatchObject({ policy: { mode: "class", slug: "" } });
});

it("preserves an explicit shipping class setting after that class is removed", async () => {
  const removedClass = record(
    "tax_class",
    "retired",
    { name: "Retired Rate", slug: "retired-rate", order: 0 },
    { deletedAt: "2026-12-18T00:00:00.000Z" },
  );
  const setting = record("store_settings", "shipping-tax-class", {
    key: "shipping_tax_class",
    valueJson: "class:retired-rate",
  });

  await expect(
    loadStoreShippingTaxClassPolicy(storageWith({ setting, classes: [removedClass] })),
  ).resolves.toMatchObject({ policy: { mode: "class", slug: "retired-rate" } });
});

it("fails closed when a saved class is malformed, unpublished, or unavailable", async () => {
  const missingClassSetting = record("store_settings", "shipping-tax-class", {
    key: "shipping_tax_class",
    valueJson: "class:deleted-class",
  });
  await expect(
    loadStoreShippingTaxClassPolicy(storageWith({ setting: missingClassSetting })),
  ).rejects.toMatchObject({ details: { reason: "STORE_SHIPPING_TAX_CLASS_INVALID" } });

  const mismatchedSetting = record("store_settings", "shipping-tax-class", {
    key: "weight_unit",
    valueJson: "inherit",
  });
  await expect(
    loadStoreShippingTaxClassPolicy(storageWith({ setting: mismatchedSetting })),
  ).rejects.toMatchObject({ details: { reason: "STORE_SHIPPING_TAX_CLASS_INVALID" } });

  await expect(
    loadStoreShippingTaxClassPolicy(
      storageWith({
        setting: record("store_settings", "shipping-tax-class", {
          key: "shipping_tax_class",
          valueJson: "none",
        }),
      }),
    ),
  ).rejects.toMatchObject({ details: { reason: "STORE_SHIPPING_TAX_CLASS_INVALID" } });

  const unpublishedClass = record(
    "tax_class",
    "draft-class",
    { name: "Draft rate", slug: "draft-rate", order: 0 },
    { published: false },
  );
  await expect(
    loadStoreShippingTaxClassPolicy(
      storageWith({
        setting: record("store_settings", "shipping-tax-class", {
          key: "shipping_tax_class",
          valueJson: "class:draft-rate",
        }),
        classes: [unpublishedClass],
      }),
    ),
  ).rejects.toMatchObject({ details: { reason: "STORE_SHIPPING_TAX_CLASS_INVALID" } });

  const duplicateClasses = [
    record("tax_class", "first", { name: "First", slug: "duplicate", order: 0 }),
    record("tax_class", "second", { name: "Second", slug: "duplicate", order: 1 }),
  ];
  await expect(
    loadStoreShippingTaxClassPolicy(storageWith({ classes: duplicateClasses })),
  ).rejects.toMatchObject({ details: { reason: "STORE_SHIPPING_TAX_CLASS_INVALID" } });

  const unavailable: Pick<StorageOps, "getDocument" | "queryDocuments"> = {
    async getDocument() {
      throw new Error("private storage detail");
    },
    async queryDocuments() {
      throw new Error("private storage detail");
    },
  };
  await expect(loadStoreShippingTaxClassPolicy(unavailable)).rejects.toMatchObject({
    code: "INTERNAL",
    details: { reason: "STORE_SHIPPING_TAX_CLASS_UNAVAILABLE" },
  });
});
