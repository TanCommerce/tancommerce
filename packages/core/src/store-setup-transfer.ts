import { checkoutDestinationSchema } from "./checkout-destination.ts";
import {
  priceDisplaySuffixSchema,
  taxPriceDisplaySchema,
  taxTotalDisplaySchema,
} from "./tax-display.ts";
import {
  STORE_PRICES_INCLUDE_TAX_SETTING_ID,
  STORE_PRICES_INCLUDE_TAX_SETTING_KEY,
  STORE_PRICE_DISPLAY_SUFFIX_SETTING_ID,
  STORE_PRICE_DISPLAY_SUFFIX_SETTING_KEY,
  STORE_SHOP_TAX_ADDRESS_SETTING_ID,
  STORE_SHOP_TAX_ADDRESS_SETTING_KEY,
  STORE_TAX_CALCULATION_BASED_ON_SETTING_ID,
  STORE_TAX_CALCULATION_BASED_ON_SETTING_KEY,
  STORE_TAX_DISPLAY_CART_SETTING_ID,
  STORE_TAX_DISPLAY_CART_SETTING_KEY,
  STORE_TAX_DISPLAY_SHOP_SETTING_ID,
  STORE_TAX_DISPLAY_SHOP_SETTING_KEY,
  STORE_TAX_ROUND_AT_SUBTOTAL_SETTING_ID,
  STORE_TAX_ROUND_AT_SUBTOTAL_SETTING_KEY,
  STORE_TAX_TOTAL_DISPLAY_SETTING_ID,
  STORE_TAX_TOTAL_DISPLAY_SETTING_KEY,
  storeCheckoutTaxPolicyFromRecords,
} from "./store-checkout-tax-policy.server.ts";
import { createHash } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import type { IndexedDocumentRecord, StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import type { StorageAdapter } from "@tanstack/cms-core/server";
import { putTransactionalDocument } from "./transactional-document.ts";
import {
  registrationPrivacyNoticeFromRecord,
  registrationPrivacyNoticeSchema,
  REGISTRATION_PRIVACY_NOTICE_ID,
} from "./registration-privacy-notice.ts";
import {
  checkoutPrivacyNoticeFromRecord,
  checkoutPrivacyNoticeSchema,
  CHECKOUT_PRIVACY_NOTICE_ID,
} from "./checkout-privacy-notice.ts";
import {
  currencyPresentationSchema,
  STORE_CURRENCY_PRESENTATION_ID,
  STORE_CURRENCY_PRESENTATION_KEY,
} from "./currency-presentation.ts";
import { dimensionUnitSettings } from "./dimension-unit-settings.ts";
import { STORE_DIMENSION_UNIT_SETTING_ID, storeDimensionUnitSchema } from "./dimension-unit.ts";
import { guestCheckoutSettings } from "./guest-checkout-settings.ts";
import { paymentSelectionSettings } from "./payment-selection-settings.ts";
import { storeTimeZoneSchema } from "./sale-pricing.ts";
import {
  storeWeekStartsOnFromRecord,
  STORE_WEEK_START_SETTING_ID,
  STORE_WEEK_START_SETTING_KEY,
  storeWeekStartsOnSchema,
} from "./store-calendar.ts";
import { currencyPresentationFromRecord } from "./store-currency-presentation.ts";
import {
  readStoreProfile,
  storeProfileName,
  STORE_PROFILE_ID,
  STORE_PROFILE_KEY,
} from "./store-profile.ts";
import {
  readSellingCountries,
  sellingCountriesSchema,
  STORE_SELLING_COUNTRIES_ID,
  STORE_SELLING_COUNTRIES_KEY,
} from "./store-selling-countries.ts";
import {
  storeTimeZoneFromRecord,
  STORE_TIME_ZONE_SETTING_ID,
  STORE_TIME_ZONE_SETTING_KEY,
} from "./store-time-zone.ts";
import {
  readStoreVisibility,
  storeVisibilitySchema,
  STORE_VISIBILITY_ID,
  STORE_VISIBILITY_KEY,
} from "./store-visibility.ts";
import { weightUnitSettings } from "./weight-unit-settings.ts";
import { STORE_WEIGHT_UNIT_SETTING_ID, storeWeightUnitSchema } from "./weight-unit.ts";

const taxPolicySchema = z.strictObject({
  calculationBasedOn: z.enum(["shipping", "billing", "base"]),
  shopTaxAddress: checkoutDestinationSchema.nullable(),
  priceBasis: z.enum(["exclusive", "inclusive"]),
  rounding: z.enum(["line", "subtotal"]),
  taxDisplayShop: taxPriceDisplaySchema,
  taxDisplayCart: taxPriceDisplaySchema,
  taxTotalDisplay: taxTotalDisplaySchema,
  priceDisplaySuffix: priceDisplaySuffixSchema,
});
type TaxPolicy = z.infer<typeof taxPolicySchema>;
export const storeSetupSettingsSchema = z.strictObject({
  profile: z.strictObject({ name: storeProfileName }),
  taxPolicy: taxPolicySchema,
  sellingCountries: sellingCountriesSchema,
  currencyPresentation: currencyPresentationSchema,
  visibility: storeVisibilitySchema,
  guestCheckoutEnabled: z.boolean(),
  requirePaymentSelection: z.boolean(),
  checkoutPrivacyNotice: checkoutPrivacyNoticeSchema,
  registrationPrivacyNotice: registrationPrivacyNoticeSchema.default(""),
  weekStartsOn: storeWeekStartsOnSchema,
  timeZone: storeTimeZoneSchema,
  weightUnit: storeWeightUnitSchema,
  dimensionUnit: storeDimensionUnitSchema,
});
export const storeSetupBundleSchema = z.strictObject({
  formatVersion: z.literal(1),
  settings: storeSetupSettingsSchema,
});
type Settings = z.infer<typeof storeSetupSettingsSchema>;
type SettingKey = keyof Settings;
type Record = IndexedDocumentRecord | null;
type Descriptor = {
  field: SettingKey;
  id: string;
  key: string;
  read: (record: Record) => z.infer<ReturnType<typeof z.json>>;
  encode: (settings: Settings) => string;
};

// This is the complete allowlist. Never enumerate arbitrary store documents.
const descriptors: ReadonlyArray<Descriptor> = [
  {
    field: "profile",
    id: STORE_PROFILE_ID,
    key: STORE_PROFILE_KEY,
    read: readStoreProfile,
    encode: (s) => JSON.stringify(s.profile),
  },
  {
    field: "sellingCountries",
    id: STORE_SELLING_COUNTRIES_ID,
    key: STORE_SELLING_COUNTRIES_KEY,
    read: readSellingCountries,
    encode: (s) => JSON.stringify(s.sellingCountries),
  },
  {
    field: "currencyPresentation",
    id: STORE_CURRENCY_PRESENTATION_ID,
    key: STORE_CURRENCY_PRESENTATION_KEY,
    read: (r) => currencyPresentationFromRecord(r).settings,
    encode: (s) => JSON.stringify(s.currencyPresentation),
  },
  {
    field: "visibility",
    id: STORE_VISIBILITY_ID,
    key: STORE_VISIBILITY_KEY,
    read: readStoreVisibility,
    encode: (s) => JSON.stringify(s.visibility),
  },
  {
    field: "guestCheckoutEnabled",
    id: "guest-checkout",
    key: "guest_checkout_enabled",
    read: (r) => guestCheckoutSettings(r).guestCheckoutEnabled,
    encode: (s) => (s.guestCheckoutEnabled ? "yes" : "no"),
  },
  {
    field: "requirePaymentSelection",
    id: "checkout-payment-selection",
    key: "checkout_payment_selection_required",
    read: (r) => paymentSelectionSettings(r).requireSelection,
    encode: (s) => (s.requirePaymentSelection ? "yes" : "no"),
  },
  {
    field: "checkoutPrivacyNotice",
    id: CHECKOUT_PRIVACY_NOTICE_ID,
    key: "checkout_privacy_notice",
    read: (r) => checkoutPrivacyNoticeFromRecord(r).notice,
    encode: (s) => s.checkoutPrivacyNotice,
  },
  {
    field: "registrationPrivacyNotice",
    id: REGISTRATION_PRIVACY_NOTICE_ID,
    key: "registration_privacy_notice",
    read: (r) => registrationPrivacyNoticeFromRecord(r).notice,
    encode: (s) => s.registrationPrivacyNotice,
  },
  {
    field: "weekStartsOn",
    id: STORE_WEEK_START_SETTING_ID,
    key: STORE_WEEK_START_SETTING_KEY,
    read: storeWeekStartsOnFromRecord,
    encode: (s) => String(s.weekStartsOn),
  },
  {
    field: "timeZone",
    id: STORE_TIME_ZONE_SETTING_ID,
    key: STORE_TIME_ZONE_SETTING_KEY,
    read: storeTimeZoneFromRecord,
    encode: (s) => s.timeZone,
  },
  {
    field: "weightUnit",
    id: STORE_WEIGHT_UNIT_SETTING_ID,
    key: "weight_unit",
    read: (r) => weightUnitSettings(r).unit,
    encode: (s) => s.weightUnit,
  },
  {
    field: "dimensionUnit",
    id: STORE_DIMENSION_UNIT_SETTING_ID,
    key: "dimension_unit",
    read: (r) => dimensionUnitSettings(r).unit,
    encode: (s) => s.dimensionUnit,
  },
];

const taxDescriptors: ReadonlyArray<{ id: string; key: string; encode: (p: TaxPolicy) => string }> =
  [
    {
      id: STORE_TAX_CALCULATION_BASED_ON_SETTING_ID,
      key: STORE_TAX_CALCULATION_BASED_ON_SETTING_KEY,
      encode: (p) => p.calculationBasedOn,
    },
    {
      id: STORE_SHOP_TAX_ADDRESS_SETTING_ID,
      key: STORE_SHOP_TAX_ADDRESS_SETTING_KEY,
      encode: (p) => (p.shopTaxAddress ? JSON.stringify(p.shopTaxAddress) : ""),
    },
    {
      id: STORE_PRICES_INCLUDE_TAX_SETTING_ID,
      key: STORE_PRICES_INCLUDE_TAX_SETTING_KEY,
      encode: (p) => (p.priceBasis === "inclusive" ? "yes" : "no"),
    },
    {
      id: STORE_TAX_ROUND_AT_SUBTOTAL_SETTING_ID,
      key: STORE_TAX_ROUND_AT_SUBTOTAL_SETTING_KEY,
      encode: (p) => (p.rounding === "subtotal" ? "yes" : "no"),
    },
    {
      id: STORE_TAX_TOTAL_DISPLAY_SETTING_ID,
      key: STORE_TAX_TOTAL_DISPLAY_SETTING_KEY,
      encode: (p) => p.taxTotalDisplay,
    },
    {
      id: STORE_TAX_DISPLAY_SHOP_SETTING_ID,
      key: STORE_TAX_DISPLAY_SHOP_SETTING_KEY,
      encode: (p) => p.taxDisplayShop,
    },
    {
      id: STORE_TAX_DISPLAY_CART_SETTING_ID,
      key: STORE_TAX_DISPLAY_CART_SETTING_KEY,
      encode: (p) => p.taxDisplayCart,
    },
    {
      id: STORE_PRICE_DISPLAY_SUFFIX_SETTING_ID,
      key: STORE_PRICE_DISPLAY_SUFFIX_SETTING_KEY,
      encode: (p) => p.priceDisplaySuffix,
    },
  ];

export async function readStoreSetup(storage: Pick<StorageOps, "getDocument">) {
  const records: Array<{ descriptor: Descriptor; record: Record; revision: number }> = [];
  const values = [];
  for (const descriptor of descriptors) {
    const record = await storage.getDocument("store_settings", descriptor.id);
    const revision = record ? z.int().positive().safe().safeParse(record.doc._revision) : null;
    if (
      record &&
      (record.deletedAt ||
        record.doc.published !== false ||
        record.doc.key !== descriptor.key ||
        !revision?.success)
    ) {
      throw new CmsError("Store setup contains an invalid setting.", "CONFLICT");
    }
    const value = descriptor.read(record);
    records.push({ descriptor, record, revision: revision?.success ? revision.data : 0 });
    values.push([descriptor.field, value]);
  }
  const taxRecords: Array<{
    descriptor: (typeof taxDescriptors)[number];
    record: Record;
    revision: number;
  }> = [];
  for (const descriptor of taxDescriptors) {
    const record = await storage.getDocument("store_settings", descriptor.id);
    const revision = record ? z.int().positive().safe().safeParse(record.doc._revision) : null;
    if (
      record &&
      (record.deletedAt ||
        record.doc.published !== false ||
        record.doc.key !== descriptor.key ||
        !revision?.success)
    ) {
      throw new CmsError("Store setup contains an invalid tax setting.", "CONFLICT");
    }
    taxRecords.push({ descriptor, record, revision: revision?.success ? revision.data : 0 });
  }
  const taxRecord = (id: string) =>
    taxRecords.find(({ descriptor }) => descriptor.id === id)?.record ?? null;
  const policy = storeCheckoutTaxPolicyFromRecords(
    {
      calculationBasedOn: taxRecord(STORE_TAX_CALCULATION_BASED_ON_SETTING_ID),
      shopTaxAddress: taxRecord(STORE_SHOP_TAX_ADDRESS_SETTING_ID),
      pricesIncludeTax: taxRecord(STORE_PRICES_INCLUDE_TAX_SETTING_ID),
      taxRoundAtSubtotal: taxRecord(STORE_TAX_ROUND_AT_SUBTOTAL_SETTING_ID),
      taxTotalDisplay: taxRecord(STORE_TAX_TOTAL_DISPLAY_SETTING_ID),
      taxDisplayShop: taxRecord(STORE_TAX_DISPLAY_SHOP_SETTING_ID),
      taxDisplayCart: taxRecord(STORE_TAX_DISPLAY_CART_SETTING_ID),
      priceDisplaySuffix: taxRecord(STORE_PRICE_DISPLAY_SUFFIX_SETTING_ID),
    },
    { allowIncompleteBaseAddress: true },
  );
  values.push([
    "taxPolicy",
    {
      calculationBasedOn: policy.calculationBasedOn,
      shopTaxAddress: policy.shopTaxAddress ?? null,
      priceBasis: policy.priceBasis,
      rounding: policy.rounding,
      taxDisplayShop: policy.taxDisplayShop,
      taxDisplayCart: policy.taxDisplayCart,
      taxTotalDisplay: policy.taxTotalDisplay,
      priceDisplaySuffix: policy.priceDisplaySuffix,
    },
  ]);
  const settings = storeSetupSettingsSchema.parse(Object.fromEntries(values));
  const targetRevision = createHash("sha256")
    .update(
      JSON.stringify([
        settings,
        records.map(({ descriptor, revision }) => [descriptor.id, revision]),
        taxRecords.map(({ descriptor, revision }) => [descriptor.id, revision]),
      ]),
    )
    .digest("hex");
  return { bundle: { formatVersion: 1 as const, settings }, targetRevision, records, taxRecords };
}

export function storeSetupPreviewToken(
  bundle: z.infer<typeof storeSetupBundleSchema>,
  targetRevision: string,
) {
  return createHash("sha256")
    .update(JSON.stringify([bundle, targetRevision]))
    .digest("hex");
}

export function changedStoreSetupFields(current: Settings, incoming: Settings) {
  const changed = descriptors.flatMap(({ field }) =>
    JSON.stringify(current[field]) !== JSON.stringify(incoming[field]) ? [field] : [],
  );
  if (JSON.stringify(current.taxPolicy) !== JSON.stringify(incoming.taxPolicy)) {
    changed.push("taxPolicy");
  }
  return changed;
}

export async function writeStoreSetup(
  tx: Parameters<Parameters<StorageAdapter["transaction"]>[0]>[0],
  current: Awaited<ReturnType<typeof readStoreSetup>>,
  incoming: Settings,
  actor: string,
) {
  const changed = changedStoreSetupFields(current.bundle.settings, incoming);
  for (const { descriptor, record, revision } of current.records) {
    if (!changed.includes(descriptor.field)) {
      continue;
    }
    await putTransactionalDocument({
      tx,
      collection: "store_settings",
      id: descriptor.id,
      title: descriptor.key,
      existing: record,
      expectedRevision: revision,
      document: {
        key: descriptor.key,
        valueJson: descriptor.encode(incoming),
        published: false,
        updatedBy: actor,
      },
    });
  }
  if (changed.includes("taxPolicy")) {
    for (const { descriptor, record, revision } of current.taxRecords) {
      await putTransactionalDocument({
        tx,
        collection: "store_settings",
        id: descriptor.id,
        title: descriptor.key,
        existing: record,
        expectedRevision: revision,
        document: {
          key: descriptor.key,
          valueJson: descriptor.encode(incoming.taxPolicy),
          published: false,
          updatedBy: actor,
        },
      });
    }
  }
  return changed;
}
