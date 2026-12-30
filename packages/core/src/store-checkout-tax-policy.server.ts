import { CmsError } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { IndexedDocumentRecord, StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { checkoutDestinationSchema } from "./checkout-destination.ts";
import { storeSettingsCollection } from "./collections/index.ts";
import {
  priceDisplaySuffixSchema,
  taxPriceDisplaySchema,
  taxTotalDisplaySchema,
} from "./tax-display.ts";
import type { TaxPriceDisplay, TaxTotalDisplay } from "./tax-display.ts";
import type { CheckoutDestination } from "./types.ts";

export const STORE_TAX_ENABLED_SETTING_ID = "tax-enabled";
export const STORE_TAX_ENABLED_SETTING_KEY = "tax_enabled";
export const STORE_TAX_CALCULATION_BASED_ON_SETTING_ID = "tax-calculation-based-on";
export const STORE_TAX_CALCULATION_BASED_ON_SETTING_KEY = "tax_calculation_based_on";
export const STORE_SHOP_TAX_ADDRESS_SETTING_ID = "shop-tax-address";
export const STORE_SHOP_TAX_ADDRESS_SETTING_KEY = "shop_tax_address";
export const STORE_PRICES_INCLUDE_TAX_SETTING_ID = "prices-include-tax";
export const STORE_PRICES_INCLUDE_TAX_SETTING_KEY = "prices_include_tax";
export const STORE_TAX_ROUND_AT_SUBTOTAL_SETTING_ID = "tax-round-at-subtotal";
export const STORE_TAX_ROUND_AT_SUBTOTAL_SETTING_KEY = "tax_round_at_subtotal";
export const STORE_TAX_TOTAL_DISPLAY_SETTING_ID = "tax-total-display";
export const STORE_TAX_TOTAL_DISPLAY_SETTING_KEY = "tax_total_display";
export const STORE_TAX_DISPLAY_SHOP_SETTING_ID = "tax-display-shop";
export const STORE_TAX_DISPLAY_SHOP_SETTING_KEY = "tax_display_shop";
export const STORE_TAX_DISPLAY_CART_SETTING_ID = "tax-display-cart";
export const STORE_TAX_DISPLAY_CART_SETTING_KEY = "tax_display_cart";
export const STORE_PRICE_DISPLAY_SUFFIX_SETTING_ID = "price-display-suffix";
export const STORE_PRICE_DISPLAY_SUFFIX_SETTING_KEY = "price_display_suffix";

const storeSettingSchema = z.object({ key: z.string(), valueJson: z.unknown() });
const taxCalculationBasedOnSchema = z.enum(["shipping", "billing", "base"]);
const pricesIncludeTaxSchema = z.enum(["yes", "no"]);
const taxRoundAtSubtotalSchema = z.enum(["yes", "no"]);

type StoreTaxSettingRecord = Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null;

export type StoreCheckoutTaxPolicy = Readonly<{
  enabled: boolean;
  calculationBasedOn: z.infer<typeof taxCalculationBasedOnSchema>;
  priceBasis: "exclusive" | "inclusive";
  rounding: "line" | "subtotal";
  taxDisplayShop: TaxPriceDisplay;
  taxDisplayCart: TaxPriceDisplay;
  taxTotalDisplay: TaxTotalDisplay;
  priceDisplaySuffix: string;
  shopTaxAddress?: CheckoutDestination;
  /** Private policy revision included in the checkout quote version. */
  version: string;
}>;

type StoreCheckoutTaxSettingsPolicy = StoreCheckoutTaxPolicy & { settingsVersion: string };

function invalidStoreCheckoutTaxPolicy() {
  return new CmsError("Store checkout tax configuration is invalid.", "CONFLICT", {
    reason: "STORE_CHECKOUT_TAX_POLICY_INVALID",
  });
}

function unavailableStoreCheckoutTaxPolicy() {
  return new CmsError("Store checkout tax configuration is unavailable.", "INTERNAL", {
    reason: "STORE_CHECKOUT_TAX_POLICY_UNAVAILABLE",
  });
}

function settingValue(
  record: StoreTaxSettingRecord,
  expectedKey: string,
): { value: unknown; revision: number } {
  if (!record || record.deletedAt) {
    return { value: undefined, revision: 0 };
  }
  const parsed = storeSettingSchema.safeParse(record.doc);
  const revision = z.int().nonnegative().safe().safeParse(record.doc._revision);
  if (!parsed.success || parsed.data.key !== expectedKey || !revision.success) {
    throw invalidStoreCheckoutTaxPolicy();
  }
  return { value: parsed.data.valueJson, revision: revision.data };
}

function parseShopTaxAddress(value: unknown): CheckoutDestination | undefined {
  if (value === undefined || value === "") {
    return undefined;
  }
  if (typeof value !== "string") {
    throw invalidStoreCheckoutTaxPolicy();
  }
  let json: unknown;
  try {
    json = JSON.parse(value);
  } catch {
    throw invalidStoreCheckoutTaxPolicy();
  }
  const parsed = checkoutDestinationSchema.safeParse(json);
  if (!parsed.success) {
    throw invalidStoreCheckoutTaxPolicy();
  }
  return parsed.data;
}

function parseTaxEnabled(record: StoreTaxSettingRecord) {
  const setting = settingValue(record, STORE_TAX_ENABLED_SETTING_KEY);
  const value = setting.value === undefined ? "yes" : setting.value;
  if (value !== "yes" && value !== "no") {
    throw invalidStoreCheckoutTaxPolicy();
  }
  return { enabled: value === "yes", revision: setting.revision };
}

/** Read the global tax switch independently of other tax settings. */
export async function loadStoreTaxEnabled(storage: Pick<StorageOps, "getDocument">) {
  let record: StoreTaxSettingRecord;
  try {
    record = await storage.getDocument(storeSettingsCollection.name, STORE_TAX_ENABLED_SETTING_ID);
  } catch {
    throw unavailableStoreCheckoutTaxPolicy();
  }
  return parseTaxEnabled(record);
}

/** Resolve private store tax settings, applying WooCommerce's shipping/exclusive defaults. */
export function storeCheckoutTaxPolicyFromRecords(
  input: {
    enabled?: StoreTaxSettingRecord;
    calculationBasedOn?: StoreTaxSettingRecord;
    shopTaxAddress?: StoreTaxSettingRecord;
    pricesIncludeTax?: StoreTaxSettingRecord;
    taxRoundAtSubtotal?: StoreTaxSettingRecord;
    taxTotalDisplay?: StoreTaxSettingRecord;
    taxDisplayShop?: StoreTaxSettingRecord;
    taxDisplayCart?: StoreTaxSettingRecord;
    priceDisplaySuffix?: StoreTaxSettingRecord;
  },
  options: { allowIncompleteBaseAddress?: boolean } = {},
): StoreCheckoutTaxSettingsPolicy {
  const enabledSetting = parseTaxEnabled(input.enabled ?? null);
  const enabledValue = enabledSetting.enabled ? "yes" : "no";
  const basisSetting = settingValue(
    input.calculationBasedOn ?? null,
    STORE_TAX_CALCULATION_BASED_ON_SETTING_KEY,
  );
  const addressSetting = settingValue(
    input.shopTaxAddress ?? null,
    STORE_SHOP_TAX_ADDRESS_SETTING_KEY,
  );
  const pricesSetting = settingValue(
    input.pricesIncludeTax ?? null,
    STORE_PRICES_INCLUDE_TAX_SETTING_KEY,
  );
  const roundingSetting = settingValue(
    input.taxRoundAtSubtotal ?? null,
    STORE_TAX_ROUND_AT_SUBTOTAL_SETTING_KEY,
  );
  const taxTotalDisplaySetting = settingValue(
    input.taxTotalDisplay ?? null,
    STORE_TAX_TOTAL_DISPLAY_SETTING_KEY,
  );
  const taxDisplayShopSetting = settingValue(
    input.taxDisplayShop ?? null,
    STORE_TAX_DISPLAY_SHOP_SETTING_KEY,
  );
  const taxDisplayCartSetting = settingValue(
    input.taxDisplayCart ?? null,
    STORE_TAX_DISPLAY_CART_SETTING_KEY,
  );
  const priceDisplaySuffixSetting = settingValue(
    input.priceDisplaySuffix ?? null,
    STORE_PRICE_DISPLAY_SUFFIX_SETTING_KEY,
  );

  const calculationBasedOn =
    basisSetting.value === undefined
      ? "shipping"
      : taxCalculationBasedOnSchema.safeParse(basisSetting.value).success
        ? taxCalculationBasedOnSchema.parse(basisSetting.value)
        : null;
  const pricesIncludeTax =
    pricesSetting.value === undefined
      ? "no"
      : pricesIncludeTaxSchema.safeParse(pricesSetting.value).success
        ? pricesIncludeTaxSchema.parse(pricesSetting.value)
        : null;
  const taxRoundAtSubtotal =
    roundingSetting.value === undefined
      ? "no"
      : taxRoundAtSubtotalSchema.safeParse(roundingSetting.value).success
        ? taxRoundAtSubtotalSchema.parse(roundingSetting.value)
        : null;
  const taxTotalDisplay =
    taxTotalDisplaySetting.value === undefined
      ? "itemized"
      : taxTotalDisplaySchema.safeParse(taxTotalDisplaySetting.value).success
        ? taxTotalDisplaySchema.parse(taxTotalDisplaySetting.value)
        : null;
  const priceDisplaySuffix =
    priceDisplaySuffixSetting.value === undefined
      ? ""
      : priceDisplaySuffixSchema.safeParse(priceDisplaySuffixSetting.value).success
        ? priceDisplaySuffixSchema.parse(priceDisplaySuffixSetting.value)
        : null;
  const enteredPriceBasis = pricesIncludeTax === "yes" ? "inclusive" : "exclusive";
  const taxDisplayShop =
    taxDisplayShopSetting.value === undefined
      ? enteredPriceBasis
      : taxPriceDisplaySchema.safeParse(taxDisplayShopSetting.value).success
        ? taxPriceDisplaySchema.parse(taxDisplayShopSetting.value)
        : null;
  const taxDisplayCart =
    taxDisplayCartSetting.value === undefined
      ? enteredPriceBasis
      : taxPriceDisplaySchema.safeParse(taxDisplayCartSetting.value).success
        ? taxPriceDisplaySchema.parse(taxDisplayCartSetting.value)
        : null;
  const shopTaxAddress = parseShopTaxAddress(addressSetting.value);

  if (
    !calculationBasedOn ||
    !pricesIncludeTax ||
    !taxRoundAtSubtotal ||
    !taxTotalDisplay ||
    !taxDisplayShop ||
    !taxDisplayCart ||
    priceDisplaySuffix === null
  ) {
    throw invalidStoreCheckoutTaxPolicy();
  }
  if (
    enabledValue === "yes" &&
    calculationBasedOn === "base" &&
    !shopTaxAddress &&
    !options.allowIncompleteBaseAddress
  ) {
    throw invalidStoreCheckoutTaxPolicy();
  }

  const normalizedShopTaxAddress = shopTaxAddress ?? null;

  return {
    enabled: enabledValue === "yes",
    calculationBasedOn,
    priceBasis: enteredPriceBasis,
    rounding: taxRoundAtSubtotal === "yes" ? "subtotal" : "line",
    taxDisplayShop,
    taxDisplayCart,
    taxTotalDisplay,
    priceDisplaySuffix,
    ...(shopTaxAddress ? { shopTaxAddress } : null),
    version: JSON.stringify([
      [enabledSetting.revision, enabledValue],
      [basisSetting.revision, basisSetting.value ?? "shipping"],
      [addressSetting.revision, normalizedShopTaxAddress],
      [pricesSetting.revision, pricesSetting.value ?? "no"],
      [roundingSetting.revision, taxRoundAtSubtotal],
    ]),
    settingsVersion: JSON.stringify([
      [enabledSetting.revision, enabledValue],
      [basisSetting.revision, calculationBasedOn],
      [addressSetting.revision, normalizedShopTaxAddress],
      [pricesSetting.revision, pricesIncludeTax],
      [roundingSetting.revision, taxRoundAtSubtotal],
      [taxTotalDisplaySetting.revision, taxTotalDisplay],
      [taxDisplayShopSetting.revision, taxDisplayShop],
      [taxDisplayCartSetting.revision, taxDisplayCart],
      [priceDisplaySuffixSetting.revision, priceDisplaySuffix],
    ]),
  };
}

/** Load tax calculation basis and catalog price policy from private store settings. */
async function loadStoreCheckoutTaxPolicyFromStorage(
  storage?: Pick<StorageOps, "getDocument">,
  options: { allowIncompleteBaseAddress?: boolean } = {},
): Promise<StoreCheckoutTaxSettingsPolicy> {
  let source: Pick<StorageOps, "getDocument">;
  try {
    source = storage ?? (await getStorage());
  } catch {
    throw unavailableStoreCheckoutTaxPolicy();
  }

  let records: Array<Awaited<ReturnType<StorageOps["getDocument"]>>>;
  try {
    records = await Promise.all([
      source.getDocument(storeSettingsCollection.name, STORE_TAX_CALCULATION_BASED_ON_SETTING_ID),
      source.getDocument(storeSettingsCollection.name, STORE_SHOP_TAX_ADDRESS_SETTING_ID),
      source.getDocument(storeSettingsCollection.name, STORE_PRICES_INCLUDE_TAX_SETTING_ID),
      source.getDocument(storeSettingsCollection.name, STORE_TAX_ROUND_AT_SUBTOTAL_SETTING_ID),
      source.getDocument(storeSettingsCollection.name, STORE_TAX_TOTAL_DISPLAY_SETTING_ID),
      source.getDocument(storeSettingsCollection.name, STORE_TAX_DISPLAY_SHOP_SETTING_ID),
      source.getDocument(storeSettingsCollection.name, STORE_TAX_DISPLAY_CART_SETTING_ID),
      source.getDocument(storeSettingsCollection.name, STORE_PRICE_DISPLAY_SUFFIX_SETTING_ID),
      source.getDocument(storeSettingsCollection.name, STORE_TAX_ENABLED_SETTING_ID),
    ]);
  } catch {
    throw unavailableStoreCheckoutTaxPolicy();
  }

  try {
    return storeCheckoutTaxPolicyFromRecords(
      {
        calculationBasedOn: records[0],
        shopTaxAddress: records[1],
        pricesIncludeTax: records[2],
        taxRoundAtSubtotal: records[3],
        taxTotalDisplay: records[4],
        taxDisplayShop: records[5],
        taxDisplayCart: records[6],
        priceDisplaySuffix: records[7],
        enabled: records[8],
      },
      options,
    );
  } catch (error) {
    if (error instanceof CmsError) {
      throw error;
    }
    throw invalidStoreCheckoutTaxPolicy();
  }
}

/** Load the strict tax calculation and catalog price policy used by checkout. */
export async function loadStoreCheckoutTaxPolicy(
  storage?: Pick<StorageOps, "getDocument">,
): Promise<StoreCheckoutTaxPolicy> {
  const { settingsVersion: _settingsVersion, ...policy } =
    await loadStoreCheckoutTaxPolicyFromStorage(storage);
  return policy;
}

/** Load the full private policy for staff administration, including repair states. */
export async function loadStoreTaxSettingsPolicy(
  storage?: Pick<StorageOps, "getDocument">,
): Promise<StoreCheckoutTaxSettingsPolicy> {
  return loadStoreCheckoutTaxPolicyFromStorage(storage, { allowIncompleteBaseAddress: true });
}

/** Load only the customer-facing literal price suffix for storefront catalog rendering. */
export async function loadStorePriceDisplaySuffix(
  storage?: Pick<StorageOps, "getDocument">,
): Promise<string> {
  let source: Pick<StorageOps, "getDocument">;
  try {
    source = storage ?? (await getStorage());
  } catch {
    throw unavailableStoreCheckoutTaxPolicy();
  }

  if (!(await loadStoreTaxEnabled(source)).enabled) {
    return "";
  }

  let record: Awaited<ReturnType<StorageOps["getDocument"]>>;
  try {
    record = await source.getDocument(
      storeSettingsCollection.name,
      STORE_PRICE_DISPLAY_SUFFIX_SETTING_ID,
    );
  } catch {
    throw unavailableStoreCheckoutTaxPolicy();
  }

  const setting = settingValue(record, STORE_PRICE_DISPLAY_SUFFIX_SETTING_KEY);
  if (setting.value === undefined) {
    return "";
  }
  const parsed = priceDisplaySuffixSchema.safeParse(setting.value);
  if (!parsed.success) {
    throw invalidStoreCheckoutTaxPolicy();
  }
  return parsed.data;
}
