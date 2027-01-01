import { expect, it } from "vite-plus/test";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import {
  marketplacePolicyCollection,
  marketplaceSellerAccountCollection,
  marketplaceSellerCollection,
  orderCollection,
  orderNoteCollection,
} from "../src/collections/index.ts";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";
import { tancommerceDefinition } from "../src/definition.ts";

it("registers the catalog through the upstream definition and runtime APIs", () => {
  const definition = defineCmsDefinition({ collections: [], plugins: [tancommerceDefinition] });
  const plugin = tancommerce();
  expect(definition.collections().map(({ name }) => name)).toEqual([
    "product_category",
    "product_tag",
    "product_attribute",
    "product_attribute_term",
    "product_brand",
    "product",
    "product_variant",
    "shipping_class",
    "tax_class",
    "review",
    "store_settings",
  ]);
  expect(
    defineCms(definition, { blockTypes: [], plugins: [plugin] }).collections.product?.name,
  ).toBe("product");
  expect(plugin.ops?.map(({ name }) => name) ?? []).toEqual([
    "tancommerceGetProductReviewSettings",
    "tancommerceListProductReviewsForModeration",
    "tancommerceModerateProductReviews",
    "tancommerceSaveProductReviewSettings",
    "tancommerceGetStockDisplaySettings",
    "tancommerceSaveStockDisplaySettings",
    "tancommerceGetStoreCatalogSettings",
    "tancommerceSaveStoreCatalogSettings",
    "tancommerceGetCouponSetupBlueprint",
    "tancommerceImportCouponSetupBlueprint",
    "tancommerceGetStoreProfile",
    "tancommerceGetStoreProfileSettings",
    "tancommerceSaveStoreProfileSettings",
    "tancommerceGetPosStoreSettings",
    "tancommerceSavePosStoreSettings",
    "tancommerceGetStripeSubscriptionReminderSettings",
    "tancommerceSaveStripeSubscriptionReminderSettings",
    "tancommerceSearchPosCatalog",
    "tancommerceGetPosVariationChoices",
    "tancommerceScanPosBarcode",
    "tancommerceGetMailIdentitySettings",
    "tancommerceSaveMailIdentitySettings",
    "tancommerceGetDimensionUnitSettings",
    "tancommerceSaveDimensionUnitSettings",
    "tancommerceGetPlaceholderImageSettings",
    "tancommerceSavePlaceholderImageSettings",
    "tancommerceGetCheckoutPrivacyNotice",
    "tancommerceGetCheckoutPrivacyNoticeSettings",
    "tancommerceSaveCheckoutPrivacyNoticeSettings",
    "tancommerceGetRegistrationPrivacyNotice",
    "tancommerceGetRegistrationPrivacyNoticeSettings",
    "tancommerceSaveRegistrationPrivacyNoticeSettings",
    "tancommerceGetOrderRetentionSettings",
    "tancommerceSaveOrderRetentionSettings",
    "tancommerceGetWeightUnitSettings",
    "tancommerceSaveWeightUnitSettings",
    "tancommerceGetStoreVisibilitySettings",
    "tancommerceSaveStoreVisibilitySettings",
    "tancommerceGetCatalogReadiness",
    "tancommerceGetCatalogIntegrity",
    "tancommercePreviewOrphanVariantUnpublish",
    "tancommerceUnpublishOrphanVariants",
    "tancommerceGetTaxSettings",
    "tancommerceSaveTaxSettings",
    "tancommerceExportVariableProductsCsv",
    "tancommerceExportProductsCsv",
    "tancommercePreviewProductsCsvImport",
    "tancommerceImportProductsCsv",
    "tancommerceUpdateProductMpnCsv",
    "tancommerceUpdateVariationCsv",
    "tancommerceImportVariableCatalog",
  ]);
});

it("allows overriding the plugin id", () => {
  expect(tancommerce({ id: "store-eu" }).definition?.name).toBe("store-eu");
});

it("requires both cart definition and shopper resolver to enable carts", () => {
  const definition = createTancommerceDefinition({ cart: true });
  const message =
    "Enable cart in the TanCommerce definition and provide resolveCartOwner together.";
  expect(() => tancommerce({ definition })).toThrow(message);
  expect(() => tancommerce({ resolveCartOwner: () => null })).toThrow(message);
});

it("keeps marketplace policy, seller and provider-account records system-private", () => {
  for (const collection of [
    marketplacePolicyCollection,
    marketplaceSellerCollection,
    marketplaceSellerAccountCollection,
    orderCollection,
  ]) {
    expect(collection.system, collection.name).toBe(true);
    expect(collection.access, collection.name).toMatchObject({
      read: [],
      write: [],
      create: [],
      update: [],
      publish: [],
      delete: [],
    });
    expect(
      collection.fields.some((field) => field.type === "json"),
      collection.name,
    ).toBe(true);
  }
});

it("keeps order notes out of generic CMS collection access", () => {
  expect(orderNoteCollection.system).toBe(true);
  expect(orderNoteCollection.access).toMatchObject({
    read: [],
    write: [],
    create: [],
    update: [],
    publish: [],
    delete: [],
  });
  expect(orderNoteCollection.fields.every((field) => field.access?.read?.length === 0)).toBe(true);
  expect(createTancommerceDefinition().collections?.map(({ name }) => name)).not.toContain(
    "order_note",
  );
  expect(
    createTancommerceDefinition({ cart: true }).collections?.map(({ name }) => name),
  ).toContain("order_note");
});
