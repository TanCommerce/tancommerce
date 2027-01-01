import { commitDocument, getStorage } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { op, staff, viewer } from "./checkout-fixture.ts";

it("previews and applies taxonomy changes while preserving each selected product's mixed state", async () => {
  await commitDocument("product_category", "bulk-category-add", {
    name: "Bulk add",
    slug: "bulk-add",
    published: true,
  });
  await commitDocument("product_category", "bulk-category-remove", {
    name: "Bulk remove",
    slug: "bulk-remove",
    published: true,
  });
  await commitDocument("product_category", "bulk-category-keep", {
    name: "Bulk keep",
    slug: "bulk-keep",
    published: true,
  });
  await commitDocument("product_brand", "bulk-brand-add", {
    name: "Bulk brand add",
    slug: "bulk-brand-add",
    published: true,
  });
  await commitDocument("product_brand", "bulk-brand-existing", {
    name: "Bulk brand existing",
    slug: "bulk-brand-existing",
    published: true,
  });
  await commitDocument("product", "bulk-product-one", {
    title: "Bulk product one",
    productType: "simple",
    categories: ["bulk-category-remove", "bulk-category-keep"],
    brands: ["bulk-brand-existing"],
    published: true,
  });
  await commitDocument("product", "bulk-product-two", {
    title: "Bulk product two",
    productType: "simple",
    categories: ["bulk-category-keep"],
    brands: [],
    published: false,
  });
  const input = {
    productIds: ["bulk-product-one", "bulk-product-two"],
    categories: { add: ["bulk-category-add"], remove: ["bulk-category-remove"] },
    brands: { add: ["bulk-brand-add"], remove: [] },
  };
  const preview = await op("tancommerceBulkEditProductTaxonomies", {
    token: staff,
    method: "POST",
    input,
  });
  expect(preview.status, await preview.clone().text()).toBe(200);
  const previewBody = z
    .object({
      result: z.object({
        token: z.hash("sha256"),
        status: z.literal("ready"),
        selected: z.number(),
        changed: z.number(),
        unchanged: z.number(),
      }),
    })
    .parse(await preview.json());
  expect(previewBody).toMatchObject({
    result: { status: "ready", selected: 2, changed: 2, unchanged: 0 },
  });
  const applyToken = previewBody.result.token;
  const applied = await op("tancommerceBulkEditProductTaxonomies", {
    token: staff,
    method: "POST",
    input: { ...input, applyToken },
  });
  expect(applied.status, await applied.clone().text()).toBe(200);
  expect(await applied.json()).toMatchObject({
    result: { status: "updated", selected: 2, changed: 2, unchanged: 0 },
  });

  const storage = await getStorage();
  const first = await storage.getDocument("product", "bulk-product-one");
  const second = await storage.getDocument("product", "bulk-product-two");
  expect(first?.doc.categories).toEqual(["bulk-category-keep", "bulk-category-add"]);
  expect(first?.doc.brands).toEqual(["bulk-brand-existing", "bulk-brand-add"]);
  expect(second?.doc.categories).toEqual(["bulk-category-keep", "bulk-category-add"]);
  expect(second?.doc.brands).toEqual(["bulk-brand-add"]);
  expect(second?.doc.published).toBe(false);
});

it("rejects stale previews, unauthorized users, duplicate IDs and unpublished added terms", async () => {
  const store = await getStorage();
  await commitDocument("product_category", "bulk-unpublished-category", {
    name: "Unpublished",
    slug: "unpublished",
    published: false,
  });
  await commitDocument("product_category", "bulk-stale-category", {
    name: "Stale",
    slug: "stale",
    published: true,
  });
  await commitDocument("product", "bulk-stale-product", {
    title: "Stale product",
    productType: "simple",
    categories: [],
    published: true,
  });
  const base = {
    productIds: ["bulk-stale-product"],
    categories: { add: ["bulk-stale-category"], remove: [] },
    brands: { add: [], remove: [] },
  };
  const unauthorized = await op("tancommerceBulkEditProductTaxonomies", {
    token: viewer,
    method: "POST",
    input: base,
  });
  expect(unauthorized.status).not.toBe(200);

  const duplicate = await op("tancommerceBulkEditProductTaxonomies", {
    token: staff,
    method: "POST",
    input: { ...base, productIds: ["bulk-stale-product", "bulk-stale-product"] },
  });
  expect(duplicate.status).not.toBe(200);

  const missing = await op("tancommerceBulkEditProductTaxonomies", {
    token: staff,
    method: "POST",
    input: { ...base, productIds: ["bulk-stale-product", "bulk-missing-product"] },
  });
  expect(missing.status).not.toBe(200);
  expect((await store.getDocument("product", "bulk-stale-product"))?.doc.categories).toEqual([]);

  const unpublished = await op("tancommerceBulkEditProductTaxonomies", {
    token: staff,
    method: "POST",
    input: { ...base, categories: { add: ["bulk-unpublished-category"], remove: [] } },
  });
  expect(unpublished.status).not.toBe(200);
  expect((await store.getDocument("product", "bulk-stale-product"))?.doc.categories).toEqual([]);

  const preview = await op("tancommerceBulkEditProductTaxonomies", {
    token: staff,
    method: "POST",
    input: base,
  });
  const token = z
    .object({ result: z.object({ token: z.hash("sha256") }) })
    .parse(await preview.json()).result.token;
  const product = await store.getDocument("product", "bulk-stale-product");
  if (!product) {
    throw new Error("Expected the test product to exist.");
  }
  await commitDocument(
    "product",
    "bulk-stale-product",
    { ...product.doc, title: "Changed after preview" },
    { expectedRevision: z.int().positive().parse(product.doc._revision) },
  );
  const stale = await op("tancommerceBulkEditProductTaxonomies", {
    token: staff,
    method: "POST",
    input: { ...base, applyToken: token },
  });
  expect(stale.status).not.toBe(200);
  expect((await store.getDocument("product", "bulk-stale-product"))?.doc.categories).toEqual([]);
});

it("fails closed for read-only and non-atomic host storage before changing products", async () => {
  const store = await getStorage();
  await commitDocument("product_category", "bulk-storage-category", {
    name: "Storage check",
    slug: "storage-check",
    published: true,
  });
  await commitDocument("product", "bulk-storage-product", {
    title: "Storage check product",
    productType: "simple",
    categories: [],
    published: true,
  });
  const transactionMode = Object.getOwnPropertyDescriptor(store, "transactionMode");
  const readOnly = Object.getOwnPropertyDescriptor(store, "readOnly");
  try {
    for (const mode of ["batch", "composite"] as const) {
      Object.defineProperty(store, "transactionMode", {
        configurable: true,
        value: mode,
      });
      const response = await op("tancommerceBulkEditProductTaxonomies", {
        token: staff,
        method: "POST",
        input: {
          productIds: ["bulk-storage-product"],
          categories: { add: ["bulk-storage-category"], remove: [] },
          brands: { add: [], remove: [] },
          applyToken: "b".repeat(64),
        },
      });
      expect(response.status).not.toBe(200);
      expect((await store.getDocument("product", "bulk-storage-product"))?.doc.categories).toEqual(
        [],
      );
    }
    Object.defineProperty(store, "readOnly", { configurable: true, value: true });
    const response = await op("tancommerceBulkEditProductTaxonomies", {
      token: staff,
      method: "POST",
      input: {
        productIds: ["bulk-storage-product"],
        categories: { add: ["bulk-storage-category"], remove: [] },
        brands: { add: [], remove: [] },
        applyToken: "c".repeat(64),
      },
    });
    expect(response.status).not.toBe(200);
    expect((await store.getDocument("product", "bulk-storage-product"))?.doc.categories).toEqual(
      [],
    );
  } finally {
    if (transactionMode) {
      Object.defineProperty(store, "transactionMode", transactionMode);
    } else {
      Reflect.deleteProperty(store, "transactionMode");
    }
    if (readOnly) {
      Object.defineProperty(store, "readOnly", readOnly);
    } else {
      Reflect.deleteProperty(store, "readOnly");
    }
  }
});
