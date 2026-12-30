import type { IndexedDocumentRecord, StorageOps } from "@tanstack/cms-core/storage";
import { expect, it } from "vite-plus/test";
import {
  loadStoreCheckoutTaxPolicy,
  loadStoreTaxSettingsPolicy,
  loadStorePriceDisplaySuffix,
} from "../src/store-checkout-tax-policy.server.ts";

function record(
  id: string,
  key: string,
  valueJson: IndexedDocumentRecord["doc"]["valueJson"],
  revision = 1,
): IndexedDocumentRecord {
  return {
    collection: "store_settings",
    id,
    doc: { key, valueJson, _revision: revision },
    updatedAt: "2026-12-17T00:00:00.000Z",
    published: true,
    locale: "en",
    slug: null,
    title: id,
    publishAt: null,
    unpublishAt: null,
    deletedAt: null,
  };
}

function storageWith(
  settings: ReadonlyArray<IndexedDocumentRecord>,
): Pick<StorageOps, "getDocument"> {
  const byId = new Map(settings.map((setting) => [setting.id, setting]));
  return {
    async getDocument(collection, id) {
      return collection === "store_settings" ? (byId.get(id) ?? null) : null;
    },
  };
}

it("defaults legacy stores to shipping-location tax and exclusive catalog prices", async () => {
  await expect(loadStoreCheckoutTaxPolicy(storageWith([]))).resolves.toMatchObject({
    calculationBasedOn: "shipping",
    priceBasis: "exclusive",
    rounding: "line",
    taxDisplayShop: "exclusive",
    taxDisplayCart: "exclusive",
    taxTotalDisplay: "itemized",
    priceDisplaySuffix: "",
    version: expect.any(String),
  });
});

it("loads subtotal tax rounding into the quote policy version", async () => {
  const line = await loadStoreCheckoutTaxPolicy(storageWith([]));
  const subtotal = await loadStoreCheckoutTaxPolicy(
    storageWith([record("tax-round-at-subtotal", "tax_round_at_subtotal", "yes", 4)]),
  );

  expect(subtotal.rounding).toBe("subtotal");
  expect(subtotal.version).not.toBe(line.version);
});

it("loads billing tax basis and inclusive prices from private store settings", async () => {
  const storage = storageWith([
    record("tax-calculation-based-on", "tax_calculation_based_on", "billing", 3),
    record("prices-include-tax", "prices_include_tax", "yes", 4),
    record("tax-total-display", "tax_total_display", "single", 5),
    record("tax-display-shop", "tax_display_shop", "exclusive", 6),
    record("tax-display-cart", "tax_display_cart", "inclusive", 7),
    record("price-display-suffix", "price_display_suffix", " incl. tax", 8),
  ]);

  await expect(loadStoreCheckoutTaxPolicy(storage)).resolves.toMatchObject({
    calculationBasedOn: "billing",
    priceBasis: "inclusive",
    taxDisplayShop: "exclusive",
    taxDisplayCart: "inclusive",
    taxTotalDisplay: "single",
    priceDisplaySuffix: " incl. tax",
  });
});

it("defaults both tax display locations to the entered inclusive catalog price basis", async () => {
  await expect(
    loadStoreCheckoutTaxPolicy(
      storageWith([record("prices-include-tax", "prices_include_tax", "yes")]),
    ),
  ).resolves.toMatchObject({
    priceBasis: "inclusive",
    taxDisplayShop: "inclusive",
    taxDisplayCart: "inclusive",
  });
});

it("loads the storefront suffix without requiring checkout tax policy", async () => {
  const suffix = record("price-display-suffix", "price_display_suffix", " incl. tax");
  await expect(loadStorePriceDisplaySuffix(storageWith([suffix]))).resolves.toBe(" incl. tax");
  await expect(loadStorePriceDisplaySuffix(storageWith([]))).resolves.toBe("");
});

it("does not change the financial quote version for display-only settings", async () => {
  const storage = storageWith([
    record("tax-total-display", "tax_total_display", "single"),
    record("price-display-suffix", "price_display_suffix", " incl. tax"),
    record("tax-display-shop", "tax_display_shop", "exclusive"),
    record("tax-display-cart", "tax_display_cart", "inclusive"),
  ]);
  const baseline = await loadStoreCheckoutTaxPolicy(storageWith([]));
  const displaySettings = await loadStoreCheckoutTaxPolicy(storage);

  expect(displaySettings.version).toBe(baseline.version);
  expect((await loadStoreTaxSettingsPolicy(storage)).settingsVersion).not.toBe(
    (await loadStoreTaxSettingsPolicy(storageWith([]))).settingsVersion,
  );
});

it("allows staff configuration to inspect an incomplete base-address policy", async () => {
  await expect(
    loadStoreTaxSettingsPolicy(
      storageWith([record("tax-calculation-based-on", "tax_calculation_based_on", "base")]),
    ),
  ).resolves.toMatchObject({ calculationBasedOn: "base", settingsVersion: expect.any(String) });
});

it("validates and normalizes the shop base tax location", async () => {
  const storage = storageWith([
    record("tax-calculation-based-on", "tax_calculation_based_on", "base"),
    record(
      "shop-tax-address",
      "shop_tax_address",
      '{"country":"us","region":"CA","postcode":"94103","city":"San Francisco"}',
    ),
  ]);

  await expect(loadStoreCheckoutTaxPolicy(storage)).resolves.toMatchObject({
    calculationBasedOn: "base",
    shopTaxAddress: { country: "US", region: "CA", postcode: "94103", city: "San Francisco" },
  });
});

it("fails closed for missing, malformed, or mismatched tax policy settings", async () => {
  await expect(
    loadStoreCheckoutTaxPolicy(
      storageWith([record("tax-calculation-based-on", "tax_calculation_based_on", "base")]),
    ),
  ).rejects.toMatchObject({
    details: { reason: "STORE_CHECKOUT_TAX_POLICY_INVALID" },
  });

  await expect(
    loadStoreCheckoutTaxPolicy(
      storageWith([record("tax-calculation-based-on", "tax_calculation_based_on", "customer")]),
    ),
  ).rejects.toMatchObject({
    details: { reason: "STORE_CHECKOUT_TAX_POLICY_INVALID" },
  });

  await expect(
    loadStoreCheckoutTaxPolicy(
      storageWith([record("prices-include-tax", "prices_include_tax", "sometimes")]),
    ),
  ).rejects.toMatchObject({
    details: { reason: "STORE_CHECKOUT_TAX_POLICY_INVALID" },
  });

  await expect(
    loadStoreCheckoutTaxPolicy(
      storageWith([record("tax-round-at-subtotal", "tax_round_at_subtotal", "sometimes")]),
    ),
  ).rejects.toMatchObject({ details: { reason: "STORE_CHECKOUT_TAX_POLICY_INVALID" } });

  await expect(
    loadStoreCheckoutTaxPolicy(
      storageWith([record("tax-total-display", "tax_total_display", "combined")]),
    ),
  ).rejects.toMatchObject({ details: { reason: "STORE_CHECKOUT_TAX_POLICY_INVALID" } });

  for (const key of ["tax_display_shop", "tax_display_cart"] as const) {
    await expect(
      loadStoreCheckoutTaxPolicy(storageWith([record(key.replaceAll("_", "-"), key, "included")])),
    ).rejects.toMatchObject({ details: { reason: "STORE_CHECKOUT_TAX_POLICY_INVALID" } });
  }

  await expect(
    loadStoreCheckoutTaxPolicy(
      storageWith([record("price-display-suffix", "price_display_suffix", "{unknown_tax}")]),
    ),
  ).rejects.toMatchObject({ details: { reason: "STORE_CHECKOUT_TAX_POLICY_INVALID" } });

  await expect(
    loadStoreCheckoutTaxPolicy(
      storageWith([record("shop-tax-address", "shop_tax_address", "not-json")]),
    ),
  ).rejects.toMatchObject({
    details: { reason: "STORE_CHECKOUT_TAX_POLICY_INVALID" },
  });
});

it("reports private storage failures without exposing backend details", async () => {
  const unavailable: Pick<StorageOps, "getDocument"> = {
    async getDocument() {
      throw new Error("private storage detail");
    },
  };

  await expect(loadStoreCheckoutTaxPolicy(unavailable)).rejects.toMatchObject({
    code: "INTERNAL",
    details: { reason: "STORE_CHECKOUT_TAX_POLICY_UNAVAILABLE" },
  });
});

it("versions the tax switch and rejects invalid values", async () => {
  const enabled = await loadStoreCheckoutTaxPolicy(storageWith([]));
  const disabled = await loadStoreCheckoutTaxPolicy(
    storageWith([
      record("tax-enabled", "tax_enabled", "no", 2),
      record("tax-calculation-based-on", "tax_calculation_based_on", "base"),
    ]),
  );
  expect(enabled.enabled).toBe(true);
  expect(disabled.enabled).toBe(false);
  expect(disabled.version).not.toBe(enabled.version);
  await expect(
    loadStoreCheckoutTaxPolicy(storageWith([record("tax-enabled", "tax_enabled", true)])),
  ).rejects.toMatchObject({ details: { reason: "STORE_CHECKOUT_TAX_POLICY_INVALID" } });
});
