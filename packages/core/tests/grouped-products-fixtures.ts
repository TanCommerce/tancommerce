import { commitDocument } from "@tanstack/cms-core/server";

export const duplicateGroupedMembership = ["first", "first"] as const;

/** Seed the ordered catalog cases shared by grouped-product tests. */
export async function seedGroupedCatalogFixture() {
  await commitDocument("product", "first", {
    title: "First cup",
    productType: "simple",
    published: true,
  });
  await commitDocument("product", "second", {
    title: "Second cup",
    productType: "simple",
    published: true,
  });
  await commitDocument("product", "draft", {
    title: "Unpublished cup",
    productType: "simple",
    published: false,
  });
  await commitDocument("product", "external", {
    title: "External cup",
    productType: "external",
    externalUrl: "https://example.com/external-cup",
    published: true,
  });
  await commitDocument("product", "variable", {
    title: "Variable cup",
    productType: "variable",
    published: true,
  });
  await commitDocument("product", "no-variant", {
    title: "Unpurchasable cup",
    productType: "simple",
    published: true,
  });
  await commitDocument("product", "legacy-simple", {
    title: "Legacy simple cup",
    published: true,
  });
  await commitDocument("product", "group", {
    title: "Breakfast set",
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
  await addVariant("group-variant", "group");
  await addVariant("first-active", "first", { priceCents: 1100 });
  await addVariant("first-inactive", "first", { isActive: false, priceCents: 900 });
  await addVariant("second-active-a", "second", { priceCents: 1200 });
  await addVariant("second-active-b", "second", { priceCents: 1300 });
  await addVariant("draft-active", "draft");
  await addVariant("external-active", "external");
  await addVariant("variable-active", "variable");
  await addVariant("legacy-active", "legacy-simple");
}

async function addVariant(
  id: string,
  product: string,
  values: { isActive?: boolean; published?: boolean; priceCents?: number } = {},
) {
  await commitDocument("product_variant", id, {
    product,
    sku: `sku-${id}`,
    currency: "USD",
    priceCents: values.priceCents ?? 1200,
    inventory: 5,
    isActive: values.isActive ?? true,
    published: values.published ?? true,
  });
}
