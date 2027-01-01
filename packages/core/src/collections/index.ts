import { validateProductCustomsField } from "../product-customs.ts";
import { posBarcodeSchema } from "../pos-barcode.ts";
import { pickupDetailsSchema } from "../shipping-pickup.ts";
import { catalogDateTimestamp } from "../catalog-date.ts";
import { optionalWeightShippingRateSchema } from "../weight-shipping-rate.ts";
import { parseStoreCatalogPageSize } from "../catalog-page-size-schema.ts";
import { defineCollection } from "@tanstack/cms-core/definition";
import type { Field, FieldAccess } from "@tanstack/cms-core/definition";
import { safeExternalUrl } from "../external-product.ts";
import { isValidCouponCode, normalizeCouponCode } from "../coupon-code.ts";
import { isValidCouponBillingEmailPattern } from "../coupon-email.ts";
import { isAdditionalTaxClassSlug } from "../tax-class.ts";
import { shippingZoneConfigurationSchema } from "../shipping-zone-schema.ts";
import { storeDimensionUnitSchema } from "../dimension-unit.ts";
import { storeWeightUnitSchema } from "../weight-unit.ts";
import { saleDateSchema, storeTimeZoneSchema } from "../sale-pricing.ts";
import { storeWeekStartsOnSchema } from "../store-calendar-schema.ts";
import { storeShippingTaxClassValueSchema } from "../shipping-tax-class.ts";
import { flatRateShippingClassSettingsSchema } from "../shipping-class-cost.ts";
import { isSupportedShippingCostExpression } from "../shipping-cost-expression.ts";
import { checkoutDestinationSchema } from "../checkout-destination.ts";
import { parseProductReviewSettingsJson } from "../review-settings-schema.ts";
import { parseStockDisplaySettingsJson } from "../stock-display-schema.ts";
import { parseStockAlertSettingsJson } from "../stock-alert-schema.ts";
import { parseStockHoldSettingsJson } from "../stock-hold-schema.ts";
import { digitalDownloadFilesSchema } from "../download-settings.ts";
import {
  priceDisplaySuffixSchema,
  taxPriceDisplaySchema,
  taxTotalDisplaySchema,
} from "../tax-display.ts";
import {
  privateCommerceAccess,
  publicCatalogAccess,
  staffOnlyAccess,
  STAFF_ROLES,
} from "../access.ts";

import { additionalCurrencyPricesSchema, catalogCurrencies } from "../catalog-currency-prices.ts";

export { catalogCurrencies };
export const productCatalogVisibilities = ["visible", "catalog", "search", "hidden"] as const;

// Published variants can outlive a parent's publication. Generic public CMS
// reads cannot join the parent, so only staff may read raw variant fields.
const variantFieldAccess = {
  read: ({ session }) =>
    session.permissions.includes("content.read") &&
    (!session.scope?.collections || session.scope.collections.includes("product_variant")),
} satisfies FieldAccess;

// Generic CMS reads can expose published documents even when collection reads are staff-only.
const staffOnlyFieldAccess = { read: STAFF_ROLES } satisfies FieldAccess;
// Backorder policy belongs in the product editor, not list summaries. The CMS
// summary API caps requested columns at 20, so hide this field from column
// discovery while keeping it readable on the product document itself.
const staffOnlyEditorFieldAccess = {
  read: ({ session, doc }) =>
    doc !== null && doc !== undefined && STAFF_ROLES.some((role) => role === session.role),
} satisfies FieldAccess;
const privateOrderNoteFieldAccess = { read: [] } satisfies FieldAccess;
const privateReviewRequestFieldAccess = { read: [] } satisfies FieldAccess;
const privateDownloadGrantFieldAccess = { read: [] } satisfies FieldAccess;

function validateLinkedProducts(value: unknown, id: string) {
  if (value === undefined || value === null) {
    return;
  }
  if (
    !Array.isArray(value) ||
    !value.every((item) => typeof item === "string" && item.length > 0)
  ) {
    return "Choose products from the product collection.";
  }
  if (value.length > 100 || new Set(value).size !== value.length || value.includes(id)) {
    return "Choose up to 100 distinct products other than this product.";
  }
}

function validateQuantity(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    return "Enter a non-negative whole number.";
  }
}

function validateProductCost(value: unknown, optional = false) {
  if (optional && (value === undefined || value === null || value === "")) {
    return;
  }
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    return "Enter a non-negative whole-number product cost in minor units.";
  }
}

type SalePriceDocument = {
  priceCents?: unknown;
  salePriceEnabled?: unknown;
  salePriceCents?: unknown;
  saleStartsOn?: unknown;
  saleEndsOn?: unknown;
};

function salePriceAmount(value: unknown): number | null {
  const amount =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^(?:0|[1-9]\d*)$/.test(value)
        ? Number(value)
        : null;
  return amount !== null && Number.isSafeInteger(amount) && amount >= 0 ? amount : null;
}

function validateSalePrice(value: unknown, { doc }: { doc: SalePriceDocument }) {
  if (doc.salePriceEnabled !== true) {
    return;
  }
  const amount = salePriceAmount(value);
  if (amount === null) {
    return "Enter a non-negative whole-number sale price in minor units.";
  }
  if (typeof doc.priceCents === "number" && amount >= doc.priceCents) {
    return "Sale price must be lower than the regular price.";
  }
}

function validateSaleDate(
  field: "saleStartsOn" | "saleEndsOn",
  value: unknown,
  { doc }: { doc: SalePriceDocument },
) {
  if (value === undefined || value === null || value === "") {
    return;
  }
  if (typeof value !== "string" || !saleDateSchema.safeParse(value).success) {
    return "Enter a valid sale calendar date.";
  }
  if (doc.salePriceEnabled !== true) {
    return;
  }
  const otherDate = field === "saleStartsOn" ? doc.saleEndsOn : doc.saleStartsOn;
  if (typeof otherDate === "string" && saleDateSchema.safeParse(otherDate).success) {
    const start = field === "saleStartsOn" ? value : otherDate;
    const end = field === "saleEndsOn" ? value : otherDate;
    if (start > end) {
      return "Sale start date must be on or before the end date.";
    }
  }
}

type ExternalSaleFields = {
  productType?: unknown;
  externalPriceEnabled?: unknown;
  externalPriceCents?: unknown;
  externalSalePriceEnabled?: unknown;
  externalSalePriceCents?: unknown;
  externalSaleStartsOn?: unknown;
  externalSaleEndsOn?: unknown;
};

function externalSaleDocument(doc: ExternalSaleFields): SalePriceDocument {
  return {
    priceCents: doc.externalPriceCents,
    salePriceEnabled:
      doc.productType === "external" &&
      doc.externalPriceEnabled === true &&
      doc.externalSalePriceEnabled === true,
    salePriceCents: doc.externalSalePriceCents,
    saleStartsOn: doc.externalSaleStartsOn,
    saleEndsOn: doc.externalSaleEndsOn,
  };
}

function validateOptionalDimension(value: unknown) {
  if (value === undefined || value === null || value === "") {
    return;
  }
  if (
    typeof value !== "string" ||
    !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) ||
    !Number.isFinite(Number(value))
  ) {
    return "Enter a non-negative decimal dimension using a period, or leave the field blank.";
  }
}

function validateOptionalWeight(value: unknown) {
  if (value === undefined || value === null || value === "") {
    return;
  }
  if (
    typeof value !== "string" ||
    !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) ||
    !Number.isFinite(Number(value))
  ) {
    return "Enter a non-negative decimal weight using a period, or leave the field blank.";
  }
}

function validateTaxClass(value: unknown) {
  if (value !== "" && !isAdditionalTaxClassSlug(value)) {
    return "Enter an empty standard class or a lowercase tax-class slug.";
  }
}

function validateTaxLocation(value: unknown) {
  if (typeof value !== "string" || value.trim() === "") {
    return "Enter a non-empty location value.";
  }
}

export const productCategoryCollection = defineCollection({
  name: "product_category",
  label: "Product Categories",
  titleField: "name",
  access: { ...publicCatalogAccess },
  fields: [
    { name: "name", label: "Name", type: "text", required: true },
    { name: "slug", label: "Slug", type: "slug", from: "name" },
    {
      name: "parent",
      label: "Parent category",
      type: "relation",
      collection: "product_category",
      required: false,
      access: { read: STAFF_ROLES },
    },
  ],
});

export const productTagCollection = defineCollection({
  name: "product_tag",
  label: "Product Tags",
  titleField: "name",
  access: { ...publicCatalogAccess },
  fields: [
    { name: "name", label: "Name", type: "text", required: true },
    { name: "slug", label: "Slug", type: "slug", from: "name" },
  ],
});

export const productAttributeCollection = defineCollection({
  name: "product_attribute",
  label: "Product Attributes",
  titleField: "name",
  access: { ...publicCatalogAccess },
  fields: [
    { name: "name", label: "Name", type: "text", required: true },
    { name: "slug", label: "Slug", type: "slug", from: "name" },
  ],
});

export const productAttributeTermCollection = defineCollection({
  name: "product_attribute_term",
  label: "Product Attribute Values",
  titleField: "name",
  access: { ...publicCatalogAccess },
  fields: [
    { name: "name", label: "Name", type: "text", required: true },
    {
      name: "attribute",
      label: "Attribute",
      type: "relation",
      collection: "product_attribute",
      required: true,
      access: { read: STAFF_ROLES },
    },
  ],
});

export const productBrandCollection = defineCollection({
  name: "product_brand",
  label: "Product Brands",
  titleField: "name",
  access: { ...publicCatalogAccess },
  fields: [
    { name: "name", label: "Name", type: "text", required: true },
    { name: "slug", label: "Slug", type: "slug", from: "name" },
  ],
});

const productCustomsCollectionFields = [
  { name: "customsCommodityCode", label: "Commodity code (HS code)" },
  { name: "customsCountryOfOrigin", label: "Country of origin" },
  { name: "customsDescription", label: "Customs description" },
] as const;

function customsFields() {
  return productCustomsCollectionFields.map(({ name, label }) => ({
    name,
    label,
    type: "text" as const,
    defaultValue: "",
    access: staffOnlyFieldAccess,
    validate: (value: unknown) => validateProductCustomsField(name, value),
  }));
}

export const productCollection = defineCollection({
  name: "product",
  label: "Products",
  titleField: "title",
  summaryField: "description",
  imageField: "image",
  access: { ...publicCatalogAccess },
  hooks: {
    preValidate({ doc, operation }) {
      if (operation === "create" && !doc.catalogDate) {
        return { catalogDate: new Date().toISOString() };
      }
    },
  },
  fields: [
    { name: "title", label: "Title", type: "text", required: true },
    { name: "slug", label: "Slug", type: "slug", from: "title" },
    {
      name: "mpn",
      label: "Manufacturer part number (MPN)",
      description: "Optional manufacturer part number exposed with the published product.",
      type: "text",
      defaultValue: "",
    },
    { name: "description", label: "Description", type: "textarea" },
    {
      name: "purchaseNote",
      label: "Purchase note",
      description: "Sent to customers for this product after a confirmed purchase.",
      type: "textarea",
      defaultValue: "",
      access: staffOnlyFieldAccess,
      validate(value) {
        if (value !== undefined && (typeof value !== "string" || value.length > 2000)) {
          return "Enter a purchase note of at most 2,000 characters.";
        }
      },
    },
    { name: "shortDescription", label: "Short description", type: "textarea", defaultValue: "" },
    ...customsFields(),
    {
      name: "featured",
      label: "Featured product",
      type: "boolean",
      defaultValue: false,
      validate(value) {
        if (typeof value !== "boolean") {
          return "Choose whether this product is featured.";
        }
      },
    },
    { name: "image", label: "Product image", type: "image" },
    {
      name: "galleryImages",
      label: "Product gallery",
      type: "array",
      defaultValue: [],
      fields: [{ name: "image", label: "Gallery image", type: "image", required: true }],
    },
    {
      name: "catalogDate",
      label: "Catalog date",
      description: "Date used for newest sorting. Set this when importing older products.",
      type: "datetime",
      access: staffOnlyFieldAccess,
      validate(value) {
        if (value === undefined || value === null || value === "") {
          return;
        }
        if (catalogDateTimestamp(value) === undefined) {
          return "Enter an ISO date and time with a time zone.";
        }
      },
    },
    {
      name: "costCents",
      label: "Default cost of goods (minor units)",
      description:
        "Staff-only default cost in each variant's price currency. Variants inherit this value unless they have an override.",
      type: "number",
      defaultValue: 0,
      access: staffOnlyFieldAccess,
      validate(value) {
        return validateProductCost(value);
      },
    },
    {
      name: "reviewsEnabled",
      label: "Enable reviews",
      description:
        "Allow reviews for this product when product reviews are enabled in Store Settings.",
      type: "boolean",
      defaultValue: true,
      access: staffOnlyFieldAccess,
      validate(value) {
        if (typeof value !== "boolean") {
          return "Choose whether reviews are enabled for this product.";
        }
      },
    },
    {
      name: "posVisible",
      label: "Show in point of sale",
      description:
        "Allow this product to appear in the point-of-sale catalog independently of online visibility.",
      type: "boolean",
      defaultValue: true,
      access: staffOnlyFieldAccess,
      validate(value) {
        if (value !== undefined && typeof value !== "boolean") {
          return "Choose whether this product appears in point of sale.";
        }
      },
    },
    {
      name: "catalogVisibility",
      label: "Catalog visibility",
      description:
        "Choose whether this published product appears in shop browsing, search, both, or only by direct link.",
      type: "select",
      options: [
        { value: "visible", label: "Shop and search" },
        { value: "catalog", label: "Shop only" },
        { value: "search", label: "Search only" },
        { value: "hidden", label: "Direct link only" },
      ],
      defaultValue: "visible",
      validate(value) {
        if (!productCatalogVisibilities.some((visibility) => visibility === value)) {
          return "Choose a supported catalog visibility.";
        }
      },
    },
    {
      name: "menuOrder",
      label: "Catalog order",
      description:
        "Lower numbers appear first in the default storefront order. Products with the same number are sorted by title.",
      type: "number",
      defaultValue: 0,
      access: staffOnlyFieldAccess,
      validate(value) {
        if (typeof value !== "number" || !Number.isSafeInteger(value)) {
          return "Enter a whole-number catalog order.";
        }
      },
    },
    {
      name: "categories",
      label: "Categories",
      type: "relation",
      collection: "product_category",
      many: true,
      required: false,
      access: { read: STAFF_ROLES },
    },
    {
      name: "tags",
      label: "Tags",
      type: "relation",
      collection: "product_tag",
      many: true,
      required: false,
      access: { read: STAFF_ROLES },
    },
    {
      name: "brands",
      label: "Brands",
      type: "relation",
      collection: "product_brand",
      many: true,
      required: false,
      access: { read: STAFF_ROLES },
    },
    {
      name: "attributeTerms",
      label: "Attribute values",
      type: "relation",
      collection: "product_attribute_term",
      many: true,
      required: false,
      access: { read: STAFF_ROLES },
    },
    {
      name: "descriptiveAttributeTerms",
      label: "Descriptive attribute values",
      description:
        "Published values displayed on the product page without creating variation choices.",
      type: "relation",
      collection: "product_attribute_term",
      many: true,
      required: false,
      showWhen: { field: "productType", equals: "variable" },
      access: staffOnlyEditorFieldAccess,
      validate(value, { doc }) {
        if (value === undefined || value === null) {
          return;
        }
        const variationTerms = Array.isArray(doc.attributeTerms) ? doc.attributeTerms : [];
        if (
          !Array.isArray(value) ||
          value.length > 1000 ||
          new Set(value).size !== value.length ||
          !value.every((term) => typeof term === "string" && !variationTerms.includes(term)) ||
          (value.length > 0 && doc.productType !== "variable")
        ) {
          return "Choose distinct descriptive values outside the variation choices.";
        }
      },
    },
    {
      name: "defaultVariationTerms",
      label: "Default variation values",
      description:
        "Choose at most one assigned value per attribute. Leave blank for shopper selection.",
      type: "relation",
      collection: "product_attribute_term",
      many: true,
      required: false,
      showWhen: { field: "productType", equals: "variable" },
      access: staffOnlyEditorFieldAccess,
      validate(value, { doc }) {
        if (value === undefined || value === null) {
          return;
        }
        const assigned = Array.isArray(doc.attributeTerms) ? doc.attributeTerms : [];
        if (
          !Array.isArray(value) ||
          value.length > 100 ||
          new Set(value).size !== value.length ||
          !value.every((term) => typeof term === "string" && assigned.includes(term)) ||
          (value.length > 0 && doc.productType !== "variable")
        ) {
          return "Choose distinct values assigned to this variable product.";
        }
      },
    },
    {
      name: "upsells",
      label: "Upsells",
      description: "Alternative products shown on the product page.",
      type: "relation",
      collection: "product",
      many: true,
      required: false,
      access: staffOnlyFieldAccess,
      validate(value, { id }) {
        return validateLinkedProducts(value, id);
      },
    },
    {
      name: "crossSells",
      label: "Cross-sells",
      description: "Complementary products for cart recommendations.",
      type: "relation",
      collection: "product",
      many: true,
      required: false,
      access: staffOnlyFieldAccess,
      validate(value, { id }) {
        return validateLinkedProducts(value, id);
      },
    },
    {
      name: "externalUrl",
      label: "External destination",
      type: "text",
      access: { read: STAFF_ROLES },
      validate(value, { doc }) {
        if (doc.productType === "external" && doc.published === true && !safeExternalUrl(value)) {
          return "Enter a valid HTTP or HTTPS URL without credentials.";
        }
      },
    },
    {
      name: "externalButtonText",
      label: "External button text",
      type: "text",
      access: { read: STAFF_ROLES },
    },
    {
      name: "externalPriceEnabled",
      label: "Show external display price",
      type: "boolean",
      defaultValue: false,
      access: { read: STAFF_ROLES },
    },
    {
      name: "externalPriceCents",
      label: "External display price (minor units)",
      type: "number",
      defaultValue: 0,
      access: { read: STAFF_ROLES },
      validate(value, { doc }) {
        if (
          doc.productType === "external" &&
          doc.published === true &&
          doc.externalPriceEnabled === true
        ) {
          const error = validateQuantity(value);
          if (error) {
            return error;
          }
          const sale = externalSaleDocument({ ...doc, externalPriceCents: value });
          const amount = salePriceAmount(sale.salePriceCents);
          if (
            sale.salePriceEnabled &&
            amount !== null &&
            typeof value === "number" &&
            amount >= value
          ) {
            return "Sale price must be lower than the regular price.";
          }
        }
      },
    },
    {
      name: "externalCurrency",
      label: "External display currency",
      type: "select",
      options: ["", ...catalogCurrencies],
      defaultValue: "",
      access: { read: STAFF_ROLES },
      validate(value, { doc }) {
        if (
          doc.productType === "external" &&
          doc.published === true &&
          doc.externalPriceEnabled === true &&
          !catalogCurrencies.some((currency) => currency === value)
        ) {
          return "Select a supported currency for the display price.";
        }
      },
    },
    {
      name: "externalSalePriceEnabled",
      label: "Enable external sale price",
      type: "boolean",
      defaultValue: false,
      showWhen: { field: "externalPriceEnabled", equals: true },
      access: { read: STAFF_ROLES },
    },
    {
      name: "externalSalePriceCents",
      label: "External sale price (minor units)",
      type: "text",
      defaultValue: "",
      showWhen: { field: "externalSalePriceEnabled", equals: true },
      access: { read: STAFF_ROLES },
      validate(value, { doc }) {
        return validateSalePrice(value, {
          doc: { ...externalSaleDocument(doc), salePriceCents: value },
        });
      },
    },
    {
      name: "externalSaleStartsOn",
      label: "External sale starts on",
      type: "date",
      showWhen: { field: "externalSalePriceEnabled", equals: true },
      access: { read: STAFF_ROLES },
      validate(value, { doc }) {
        return validateSaleDate("saleStartsOn", value, { doc: externalSaleDocument(doc) });
      },
    },
    {
      name: "externalSaleEndsOn",
      label: "External sale ends on",
      type: "date",
      showWhen: { field: "externalSalePriceEnabled", equals: true },
      access: { read: STAFF_ROLES },
      validate(value, { doc }) {
        return validateSaleDate("saleEndsOn", value, { doc: externalSaleDocument(doc) });
      },
    },
    {
      name: "productType",
      label: "Type",
      type: "select",
      options: ["simple", "variable", "subscription", "digital", "bundle", "external", "grouped"],
      defaultValue: "simple",
    },
    {
      name: "soldIndividually",
      label: "Sold individually",
      description:
        "Limit this product to one item per shopper order, including across its variants.",
      type: "boolean",
      defaultValue: false,
      access: staffOnlyFieldAccess,
      validate(value) {
        if (typeof value !== "boolean") {
          return "Choose whether this product is sold individually.";
        }
      },
    },
    {
      name: "sku",
      label: "Product SKU",
      description:
        "Optional identifier for variable, external and grouped products. Variations retain their own SKUs.",
      type: "text",
      access: staffOnlyFieldAccess,
      validate(value, { doc }) {
        if (value === undefined || value === "") {
          return;
        }
        if (
          !["variable", "external", "grouped"].includes(String(doc.productType)) ||
          typeof value !== "string" ||
          value !== value.trim() ||
          value.length > 200
        ) {
          return "Enter a trimmed SKU for a variable, external or grouped product, up to 200 characters.";
        }
      },
    },
    {
      name: "sharedStockEnabled",
      label: "Manage shared variation stock",
      description: "Allow variations to draw stock from this product.",
      type: "boolean",
      defaultValue: false,
      showWhen: { field: "productType", equals: "variable" },
      access: staffOnlyEditorFieldAccess,
    },
    {
      name: "sharedStockQuantity",
      label: "Shared stock quantity",
      type: "number",
      defaultValue: 0,
      min: 0,
      showWhen: { field: "sharedStockEnabled", equals: true },
      access: staffOnlyEditorFieldAccess,
      validate: validateQuantity,
    },
    {
      name: "backorders",
      label: "Default backorder policy",
      description:
        "Default policy for tracked variants that use the product setting. A variant can override this policy.",
      type: "select",
      options: [
        { value: "no", label: "Do not allow" },
        { value: "notify", label: "Allow, but notify shopper" },
        { value: "allow", label: "Allow" },
      ],
      defaultValue: "no",
      access: staffOnlyEditorFieldAccess,
      validate(value) {
        if (value !== "no" && value !== "notify" && value !== "allow") {
          return "Choose a supported default backorder policy.";
        }
      },
    },
    {
      name: "lowStockAmountOverride",
      label: "Low stock amount override",
      description:
        "Use a product-specific low-stock alert amount for tracked variants. Variants can set their own amount.",
      type: "group",
      fields: [
        {
          name: "enabled",
          label: "Override low stock amount",
          type: "boolean",
          defaultValue: false,
        },
        {
          name: "amount",
          label: "Low stock amount",
          type: "number",
          defaultValue: 0,
          min: 0,
          showWhen: { field: "enabled", equals: true },
          validate: validateQuantity,
        },
      ],
      access: staffOnlyFieldAccess,
    },
    {
      name: "virtual",
      label: "Virtual",
      description: "A virtual product is not shipped. Variable products set this per variant.",
      type: "boolean",
      defaultValue: false,
      showWhen: { field: "productType", equals: "simple" },
      access: staffOnlyFieldAccess,
    },
    {
      name: "downloadFiles",
      label: "Download Files",
      description:
        "Upload private files through the host's CMS media adapter. Only customer-facing names and opaque asset IDs are saved. Public media URLs are not stored here.",
      type: "json",
      input: "privateDownloadFiles",
      defaultValue: [],
      access: staffOnlyEditorFieldAccess,
      validate(value) {
        const parsed = digitalDownloadFilesSchema.safeParse(value ?? []);
        return parsed.success ? undefined : parsed.error.issues[0]?.message;
      },
    },
    {
      name: "downloadLimit",
      label: "Download Limit",
      description: "Maximum authorized download requests per purchased file. Zero means unlimited.",
      type: "number",
      defaultValue: 0,
      access: staffOnlyEditorFieldAccess,
      validate(value) {
        if (
          typeof value !== "number" ||
          !Number.isSafeInteger(value) ||
          value < 0 ||
          value > 100_000
        ) {
          return "Enter a whole-number download limit from zero to 100,000.";
        }
      },
    },
    {
      name: "downloadLimitPerUnit",
      label: "Multiply download limit by quantity",
      description: "Allow the configured number of downloads for each purchased unit.",
      type: "boolean",
      defaultValue: false,
      access: staffOnlyEditorFieldAccess,
    },
    {
      name: "downloadExpiryDays",
      label: "Download Expiry (days)",
      description: "Days after payment that downloads remain available. Zero means no expiry.",
      type: "number",
      defaultValue: 0,
      access: staffOnlyEditorFieldAccess,
      validate(value) {
        if (
          typeof value !== "number" ||
          !Number.isSafeInteger(value) ||
          value < 0 ||
          value > 36_500
        ) {
          return "Enter a whole-number expiry from zero to 36,500 days.";
        }
      },
    },
    {
      name: "taxStatus",
      label: "Tax status",
      type: "select",
      options: ["taxable", "shipping", "none"],
      defaultValue: "taxable",
      access: staffOnlyFieldAccess,
    },
    {
      name: "taxClass",
      label: "Tax class",
      description: "Choose a published additional tax class, or use the standard class.",
      type: "text",
      input: "taxClass",
      defaultValue: "",
      validate: validateTaxClass,
      access: staffOnlyFieldAccess,
    },
    {
      name: "groupedProducts",
      label: "Grouped products",
      description: "Choose simple products in the order they should appear in the group.",
      type: "relation",
      collection: "product",
      many: true,
      required: false,
      showWhen: { field: "productType", equals: "grouped" },
      access: { read: STAFF_ROLES },
      validate(value, { id }) {
        if (value === undefined) {
          return;
        }
        if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
          return "Choose products from the product collection.";
        }
        if (value.includes(id)) {
          return "A grouped product cannot contain itself.";
        }
        if (new Set(value).size !== value.length) {
          return "Choose each grouped product only once.";
        }
      },
    },
    {
      name: "shippingClass",
      label: "Shipping Class",
      type: "relation",
      collection: "shipping_class",
      required: false,
      access: { read: STAFF_ROLES },
    },
    {
      name: "length",
      label: "Length",
      description:
        "Dimension in the store's configured unit. Blank variation values inherit from the product.",
      type: "text",
      defaultValue: "",
      access: staffOnlyFieldAccess,
      validate: validateOptionalDimension,
    },
    {
      name: "width",
      label: "Width",
      description:
        "Dimension in the store's configured unit. Blank variation values inherit from the product.",
      type: "text",
      defaultValue: "",
      access: staffOnlyFieldAccess,
      validate: validateOptionalDimension,
    },
    {
      name: "height",
      label: "Height",
      description:
        "Dimension in the store's configured unit. Blank variation values inherit from the product.",
      type: "text",
      defaultValue: "",
      access: staffOnlyFieldAccess,
      validate: validateOptionalDimension,
    },
    {
      name: "weight",
      label: "Weight",
      description:
        "Weight in the store's configured weight unit. Variants inherit this value when blank.",
      type: "text",
      defaultValue: "",
      access: staffOnlyFieldAccess,
      validate: validateOptionalWeight,
    },
  ],
});

export const productVariantCollection = defineCollection({
  name: "product_variant",
  label: "Product Variants",
  titleField: "sku",
  access: { ...publicCatalogAccess },
  fields: [
    ...customsFields(),
    {
      name: "purchaseNote",
      label: "Variation purchase note",
      description: "Leave blank to inherit the product purchase note.",
      type: "textarea",
      defaultValue: "",
      access: variantFieldAccess,
      validate(value) {
        if (value !== undefined && (typeof value !== "string" || value.length > 2000)) {
          return "Enter a purchase note of at most 2,000 characters.";
        }
      },
    },
    {
      name: "image",
      label: "Variation image",
      type: "image",
      access: variantFieldAccess,
    },
    {
      name: "galleryImages",
      label: "Variation gallery",
      type: "array",
      defaultValue: [],
      access: variantFieldAccess,
      fields: [{ name: "image", label: "Gallery image", type: "image", required: true }],
    },
    {
      name: "gtin",
      label: "GTIN / barcode",
      description:
        "Optional numeric GTIN-8, GTIN-12, GTIN-13 or GTIN-14 for point-of-sale scanning.",
      type: "text",
      defaultValue: "",
      access: variantFieldAccess,
      validate(value) {
        if (value !== undefined && value !== "" && !posBarcodeSchema.safeParse(value).success) {
          return "Enter an 8, 12, 13 or 14 digit GTIN.";
        }
      },
    },
    {
      name: "sku",
      label: "SKU",
      type: "text",
      required: true,
      unique: true,
      access: variantFieldAccess,
    },
    {
      name: "mpn",
      label: "Manufacturer part number (MPN)",
      description: "Optional manufacturer part number for this product variant.",
      type: "text",
      defaultValue: "",
    },
    {
      name: "product",
      label: "Product",
      type: "relation",
      collection: "product",
      required: false,
      access: variantFieldAccess,
      validate(value, { doc }) {
        if (doc.published === true && (typeof value !== "string" || value.length === 0)) {
          return "Select a product before publishing the variant.";
        }
      },
    },
    {
      name: "variationAttributeTerms",
      label: "Variation attribute values",
      description:
        "Choose one value per fixed attribute. Configure any remaining attributes below.",
      type: "relation",
      collection: "product_attribute_term",
      many: true,
      required: false,
      access: variantFieldAccess,
      validate(value) {
        if (value === undefined || value === null) {
          return;
        }
        if (
          !Array.isArray(value) ||
          !value.every((item) => typeof item === "string" && item.length > 0) ||
          new Set(value).size !== value.length
        ) {
          return "Choose each variation attribute value only once.";
        }
      },
    },
    {
      name: "variationAnyAttributes",
      label: "Any variation attribute",
      description: "Attributes for which this variation accepts any assigned value.",
      type: "relation",
      collection: "product_attribute",
      many: true,
      required: false,
      access: variantFieldAccess,
      validate(value) {
        if (value === undefined || value === null) {
          return;
        }
        if (
          !Array.isArray(value) ||
          !value.every((id) => typeof id === "string" && id.length > 0) ||
          new Set(value).size !== value.length
        ) {
          return "Choose each wildcard attribute only once.";
        }
      },
    },
    {
      name: "variationMenuOrder",
      label: "Variation order",
      description: "Lower numbers take precedence when several variations match.",
      type: "number",
      defaultValue: 0,
      access: variantFieldAccess,
      validate(value) {
        if (typeof value !== "number" || !Number.isSafeInteger(value)) {
          return "Enter a whole-number variation order.";
        }
      },
    },
    {
      name: "virtual",
      label: "Virtual",
      description:
        "When enabled, this variant is not shipped. Set it per variation for variable products.",
      type: "boolean",
      defaultValue: false,
      access: variantFieldAccess,
    },
    {
      name: "downloadFiles",
      label: "Download Files",
      description:
        "Upload private files through the host's CMS media adapter. Only customer-facing names and opaque asset IDs are saved. Variable products configure downloads per variation.",
      type: "json",
      input: "privateDownloadFiles",
      defaultValue: [],
      access: staffOnlyEditorFieldAccess,
      validate(value) {
        const parsed = digitalDownloadFilesSchema.safeParse(value ?? []);
        return parsed.success ? undefined : parsed.error.issues[0]?.message;
      },
    },
    {
      name: "downloadLimit",
      label: "Download Limit",
      description: "Maximum authorized download requests per purchased file. Zero means unlimited.",
      type: "number",
      defaultValue: 0,
      access: staffOnlyEditorFieldAccess,
      validate(value) {
        if (
          typeof value !== "number" ||
          !Number.isSafeInteger(value) ||
          value < 0 ||
          value > 100_000
        ) {
          return "Enter a whole-number download limit from zero to 100,000.";
        }
      },
    },
    {
      name: "downloadLimitPerUnit",
      label: "Multiply download limit by quantity",
      description: "Allow the configured number of downloads for each purchased unit.",
      type: "boolean",
      defaultValue: false,
      access: staffOnlyEditorFieldAccess,
    },
    {
      name: "downloadExpiryDays",
      label: "Download Expiry (days)",
      description: "Days after payment that downloads remain available. Zero means no expiry.",
      type: "number",
      defaultValue: 0,
      access: staffOnlyEditorFieldAccess,
      validate(value) {
        if (
          typeof value !== "number" ||
          !Number.isSafeInteger(value) ||
          value < 0 ||
          value > 36_500
        ) {
          return "Enter a whole-number expiry from zero to 36,500 days.";
        }
      },
    },
    {
      name: "priceCents",
      label: "Regular price (minor units)",
      type: "number",
      required: true,
      access: variantFieldAccess,
      validate(value, { doc }) {
        const quantityError = validateQuantity(value);
        if (quantityError) {
          return quantityError;
        }
        const salePrice = salePriceAmount(doc.salePriceCents);
        if (
          doc.salePriceEnabled === true &&
          salePrice !== null &&
          typeof value === "number" &&
          salePrice >= value
        ) {
          return "Sale price must be lower than the regular price.";
        }
      },
    },
    {
      name: "costOverrideEnabled",
      label: "Use a variation cost override",
      description: "When off, this variation inherits the product's default cost.",
      type: "boolean",
      defaultValue: false,
      access: staffOnlyFieldAccess,
    },
    {
      name: "costCents",
      label: "Cost of goods override (minor units)",
      description:
        "Staff-only unit cost in this variant's price currency. Zero is an explicit override when enabled.",
      type: "number",
      defaultValue: 0,
      showWhen: { field: "costOverrideEnabled", equals: true },
      access: staffOnlyFieldAccess,
      validate(value) {
        return validateProductCost(value);
      },
    },
    {
      name: "salePriceEnabled",
      label: "Enable sale price",
      description: "Turn on a discounted amount and optionally schedule when it applies.",
      type: "boolean",
      defaultValue: false,
      access: variantFieldAccess,
    },
    {
      name: "salePriceCents",
      label: "Sale price (minor units)",
      description: "The discounted amount must be lower than the regular price.",
      type: "text",
      defaultValue: "",
      required: true,
      showWhen: { field: "salePriceEnabled", equals: true },
      access: variantFieldAccess,
      validate: validateSalePrice,
    },
    {
      name: "saleStartsOn",
      label: "Sale starts on",
      description: "Optional store-local calendar date. A sale starts at midnight on this date.",
      type: "date",
      showWhen: { field: "salePriceEnabled", equals: true },
      access: variantFieldAccess,
      validate(value, context) {
        return validateSaleDate("saleStartsOn", value, context);
      },
    },
    {
      name: "saleEndsOn",
      label: "Sale ends on",
      description: "Optional inclusive store-local date. A sale ends at 11:59 pm on this date.",
      type: "date",
      showWhen: { field: "salePriceEnabled", equals: true },
      access: variantFieldAccess,
      validate(value, context) {
        return validateSaleDate("saleEndsOn", value, context);
      },
    },
    {
      name: "currency",
      label: "Currency",
      type: "select",
      options: catalogCurrencies,
      defaultValue: "USD",
      access: variantFieldAccess,
    },
    {
      name: "additionalCurrencyPrices",
      label: "Additional currency prices",
      description:
        "Enter fixed amounts in minor units. The regular sale schedule applies to the default currency.",
      type: "array",
      defaultValue: [],
      access: variantFieldAccess,
      fields: [
        {
          name: "currency",
          label: "Currency",
          type: "select",
          options: catalogCurrencies,
          required: true,
        },
        {
          name: "amount",
          label: "Price (minor units)",
          type: "number",
          required: true,
          validate: validateQuantity,
        },
      ],
      validate(value, { doc }) {
        const parsed = additionalCurrencyPricesSchema.safeParse(value ?? []);
        if (!parsed.success) {
          return parsed.error.issues[0]?.message;
        }
        if (parsed.data.some(({ currency }) => currency === doc.currency)) {
          return "Set the default currency amount in Regular price.";
        }
      },
    },
    {
      name: "trackInventory",
      label: "Track inventory",
      type: "boolean",
      defaultValue: true,
      access: variantFieldAccess,
    },
    {
      name: "stockSource",
      label: "Stock source",
      type: "select",
      options: [
        { value: "variant", label: "This variation" },
        { value: "product", label: "Shared product stock" },
      ],
      defaultValue: "variant",
      access: variantFieldAccess,
      validate(value) {
        if (value !== undefined && value !== "variant" && value !== "product") {
          return "Choose a valid stock source.";
        }
      },
    },
    {
      name: "backorders",
      label: "Backorder policy",
      description: "Use the product policy or override it for this tracked variant.",
      type: "select",
      options: [
        { value: "inherit", label: "Use product default" },
        { value: "no", label: "Do not allow" },
        { value: "notify", label: "Allow, but notify shopper" },
        { value: "allow", label: "Allow" },
      ],
      defaultValue: "inherit",
      showWhen: { field: "trackInventory", equals: true },
      access: variantFieldAccess,
      validate(value, { doc }) {
        if (value !== "inherit" && value !== "no" && value !== "notify" && value !== "allow") {
          return "Choose whether tracked stock can be backordered.";
        }
        if (doc.trackInventory === false && value !== "no" && value !== "inherit") {
          return "Backorders are available only when inventory is tracked.";
        }
      },
    },
    {
      name: "stockStatus",
      label: "Stock status when inventory is not tracked",
      description:
        "On backorder lets shoppers buy this variant. The starter shows this status on the product detail page.",
      type: "select",
      options: [
        { value: "in_stock", label: "In stock" },
        { value: "out_of_stock", label: "Out of stock" },
        { value: "on_backorder", label: "On backorder" },
      ],
      defaultValue: "in_stock",
      showWhen: { field: "trackInventory", equals: false },
      access: variantFieldAccess,
    },
    {
      name: "lowStockAmountOverrideEnabled",
      label: "Override low stock amount",
      description:
        "Use a variant-specific low-stock alert amount instead of the product or store setting.",
      type: "boolean",
      defaultValue: false,
      access: variantFieldAccess,
    },
    {
      name: "lowStockAmount",
      label: "Low stock amount",
      type: "number",
      defaultValue: 0,
      min: 0,
      showWhen: { field: "lowStockAmountOverrideEnabled", equals: true },
      access: variantFieldAccess,
      validate: validateQuantity,
    },
    {
      name: "inventory",
      label: "Inventory",
      type: "number",
      defaultValue: 0,
      access: variantFieldAccess,
      validate: validateQuantity,
    },
    {
      name: "isActive",
      label: "Active",
      type: "boolean",
      defaultValue: true,
      access: variantFieldAccess,
    },
    {
      name: "shippingClass",
      label: "Shipping Class Override",
      type: "relation",
      collection: "shipping_class",
      required: false,
      access: variantFieldAccess,
    },
    {
      name: "length",
      label: "Length",
      description:
        "Dimension in the store's configured unit. Blank variation values inherit from the product.",
      type: "text",
      defaultValue: "",
      access: variantFieldAccess,
      validate: validateOptionalDimension,
    },
    {
      name: "width",
      label: "Width",
      description:
        "Dimension in the store's configured unit. Blank variation values inherit from the product.",
      type: "text",
      defaultValue: "",
      access: variantFieldAccess,
      validate: validateOptionalDimension,
    },
    {
      name: "height",
      label: "Height",
      description:
        "Dimension in the store's configured unit. Blank variation values inherit from the product.",
      type: "text",
      defaultValue: "",
      access: variantFieldAccess,
      validate: validateOptionalDimension,
    },
    {
      name: "weight",
      label: "Weight Override",
      description:
        "Weight in the store's configured unit. Leave blank to inherit the product weight.",
      type: "text",
      defaultValue: "",
      access: variantFieldAccess,
      validate: validateOptionalWeight,
    },
  ],
});

export const shippingClassCollection = defineCollection({
  name: "shipping_class",
  label: "Shipping Classes",
  titleField: "name",
  access: { ...staffOnlyAccess },
  fields: [
    { name: "name", label: "Name", type: "text", required: true },
    {
      name: "slug",
      label: "Class slug",
      type: "slug",
      from: "name",
      required: true,
      unique: true,
      access: staffOnlyFieldAccess,
      validate(value) {
        if (typeof value !== "string" || !/^[a-z0-9][a-z0-9_-]*$/.test(value)) {
          return "Enter a unique lowercase shipping-class slug.";
        }
      },
    },
  ],
});

export const couponCollection = defineCollection({
  name: "coupon",
  label: "Coupons",
  titleField: "code",
  access: { ...staffOnlyAccess },
  hooks: {
    preValidate({ doc }) {
      if (typeof doc.code !== "string") {
        return;
      }
      return { code: normalizeCouponCode(doc.code) };
    },
  },
  fields: [
    {
      name: "code",
      label: "Code",
      type: "text",
      required: true,
      unique: true,
      access: staffOnlyFieldAccess,
      validate(value) {
        if (typeof value !== "string" || !isValidCouponCode(value)) {
          return "Enter a coupon code with 1 to 64 characters.";
        }
      },
    },
    {
      name: "status",
      label: "Status",
      type: "select",
      options: ["active", "disabled"],
      defaultValue: "active",
      access: staffOnlyFieldAccess,
    },
    {
      name: "discountType",
      label: "Discount Type",
      type: "select",
      options: ["percent", "fixed_product", "fixed_cart"],
      required: true,
      access: staffOnlyFieldAccess,
    },
    {
      name: "amount",
      label: "Amount in minor units or percentage basis points",
      type: "number",
      required: true,
      access: staffOnlyFieldAccess,
      validate(value, { doc }) {
        if (
          typeof value !== "number" ||
          !Number.isSafeInteger(value) ||
          value < 0 ||
          (value === 0 && doc.freeShipping !== true)
        ) {
          return "Enter a positive whole-number coupon amount, or enable free shipping for a zero-amount coupon.";
        }
        if (doc.discountType === "percent" && value > 10_000) {
          return "Percentage coupons cannot exceed 100 percent.";
        }
        const requiresCurrency =
          (doc.discountType !== "percent" && value > 0) ||
          (typeof doc.minimumSpendAmount === "number" && doc.minimumSpendAmount > 0) ||
          (typeof doc.maximumSpendAmount === "number" && doc.maximumSpendAmount > 0);
        if (
          requiresCurrency &&
          (typeof doc.currency !== "string" ||
            !catalogCurrencies.some((currency) => currency === doc.currency))
        ) {
          return "Choose the currency for this fixed discount or spend rule.";
        }
      },
    },
    {
      name: "freeShipping",
      label: "Allow Free Shipping",
      type: "boolean",
      defaultValue: false,
      access: staffOnlyFieldAccess,
    },
    {
      name: "minimumSpendAmount",
      label: "Minimum Spend (minor units)",
      type: "number",
      required: false,
      access: staffOnlyFieldAccess,
      validate(value, { doc }) {
        if (value === undefined || value === null || value === "") {
          return;
        }
        if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
          return "Enter a non-negative whole-number minimum spend.";
        }
        if (
          value > 0 &&
          (typeof doc.currency !== "string" ||
            !catalogCurrencies.some((currency) => currency === doc.currency))
        ) {
          return "Choose the currency for this fixed discount or spend rule.";
        }
        const maximum = doc.maximumSpendAmount;
        if (typeof maximum === "number" && maximum > 0 && value > maximum) {
          return "Minimum spend cannot exceed maximum spend.";
        }
      },
    },
    {
      name: "maximumSpendAmount",
      label: "Maximum Spend (minor units)",
      type: "number",
      required: false,
      access: staffOnlyFieldAccess,
      validate(value, { doc }) {
        if (value === undefined || value === null || value === "") {
          return;
        }
        if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
          return "Enter a non-negative whole-number maximum spend.";
        }
        if (
          value > 0 &&
          (typeof doc.currency !== "string" ||
            !catalogCurrencies.some((currency) => currency === doc.currency))
        ) {
          return "Choose the currency for this fixed discount or spend rule.";
        }
      },
    },
    {
      name: "usageLimit",
      label: "Usage Limit",
      type: "number",
      required: false,
      defaultValue: 0,
      access: staffOnlyFieldAccess,
      validate: validateQuantity,
    },
    {
      name: "usageLimitPerUser",
      label: "Usage Limit Per Shopper",
      type: "number",
      required: false,
      defaultValue: 0,
      access: staffOnlyFieldAccess,
      validate: validateQuantity,
    },
    {
      name: "individualUse",
      label: "Individual Use Only",
      description: "Do not combine this coupon with other coupon codes.",
      type: "boolean",
      required: false,
      defaultValue: false,
      access: staffOnlyFieldAccess,
    },
    {
      name: "limitUsageToItems",
      label: "Limit Discounted Items (0 = unlimited)",
      description:
        "Maximum eligible item quantity discounted by percentage or fixed-product coupons. Fixed-cart discounts ignore this limit.",
      type: "number",
      required: false,
      defaultValue: 0,
      access: staffOnlyFieldAccess,
      validate: validateQuantity,
    },
    {
      name: "currency",
      label: "Discount or spend-limit currency",
      type: "select",
      options: catalogCurrencies,
      access: staffOnlyFieldAccess,
    },
    {
      name: "includedProductIds",
      label: "Included Products",
      type: "relation",
      collection: "product",
      many: true,
      required: false,
      access: staffOnlyFieldAccess,
    },
    {
      name: "excludedProductIds",
      label: "Excluded Products",
      type: "relation",
      collection: "product",
      many: true,
      required: false,
      access: staffOnlyFieldAccess,
    },
    {
      name: "variantRestrictions",
      label: "Product Variant Restrictions",
      type: "group",
      access: staffOnlyFieldAccess,
      fields: [
        {
          name: "includedVariantIds",
          label: "Included Product Variants",
          description:
            "Specific variants that qualify. A product target still includes all its variants.",
          type: "relation",
          collection: "product_variant",
          many: true,
          required: false,
          access: staffOnlyFieldAccess,
        },
        {
          name: "excludedVariantIds",
          label: "Excluded Product Variants",
          description:
            "Specific variants excluded from product discounts or fixed-cart eligibility.",
          type: "relation",
          collection: "product_variant",
          many: true,
          required: false,
          access: staffOnlyFieldAccess,
        },
      ],
    },
    {
      name: "includedCategoryIds",
      label: "Included Categories",
      type: "relation",
      collection: "product_category",
      many: true,
      required: false,
      access: staffOnlyFieldAccess,
    },
    {
      name: "excludedCategoryIds",
      label: "Excluded Categories",
      type: "relation",
      collection: "product_category",
      many: true,
      required: false,
      access: staffOnlyFieldAccess,
    },
    {
      name: "includedBrandIds",
      label: "Included Brands",
      type: "relation",
      collection: "product_brand",
      many: true,
      required: false,
      access: staffOnlyFieldAccess,
    },
    {
      name: "excludedBrandIds",
      label: "Excluded Brands",
      type: "relation",
      collection: "product_brand",
      many: true,
      required: false,
      access: staffOnlyFieldAccess,
    },
    {
      name: "excludeSaleItems",
      label: "Exclude Sale Items",
      description: "Reject this coupon when the cart contains any item with an active sale price.",
      type: "boolean",
      defaultValue: false,
      access: staffOnlyFieldAccess,
    },
    {
      name: "allowedBillingEmails",
      label: "Allowed Billing Emails",
      description: "A coupon can be used only with a matching checkout email. Use * as a wildcard.",
      type: "array",
      defaultValue: [],
      fields: [
        {
          name: "email",
          label: "Email or wildcard pattern",
          type: "text",
          required: true,
          access: staffOnlyFieldAccess,
          validate(value) {
            if (!isValidCouponBillingEmailPattern(value)) {
              return "Enter a valid email address or asterisk wildcard such as *@example.com.";
            }
          },
        },
      ],
      access: staffOnlyFieldAccess,
    },
    {
      name: "marketplaceSeller",
      label: "Marketplace Seller",
      description: "Limit the coupon to this seller's items in the specified marketplace.",
      type: "group",
      access: staffOnlyFieldAccess,
      fields: [
        {
          name: "marketplaceId",
          label: "Marketplace ID",
          type: "text",
          access: staffOnlyFieldAccess,
        },
        { name: "sellerId", label: "Seller ID", type: "text", access: staffOnlyFieldAccess },
      ],
    },
    {
      name: "startsAt",
      label: "Starts At",
      description: "Leave blank to make an active coupon available immediately.",
      type: "datetime",
      access: staffOnlyFieldAccess,
      validate(value, { doc }) {
        if (
          typeof value === "string" &&
          value &&
          typeof doc.expiresAt === "string" &&
          Date.parse(value) > Date.parse(doc.expiresAt)
        ) {
          return "Coupon start must be at or before expiry.";
        }
      },
    },
    { name: "expiresAt", label: "Expires At", type: "datetime", access: staffOnlyFieldAccess },
  ],
});

export const shippingZoneCollection = defineCollection({
  name: "shipping_zone",
  label: "Shipping Zones",
  titleField: "name",
  access: { ...staffOnlyAccess },
  fields: [
    { name: "name", label: "Name", type: "text", required: true, access: staffOnlyFieldAccess },
    {
      name: "order",
      label: "Order",
      type: "number",
      defaultValue: 0,
      access: staffOnlyFieldAccess,
    },
    {
      name: "locations",
      label: "Country, Region, and Continent Locations",
      type: "json",
      defaultValue: [],
      access: staffOnlyFieldAccess,
      validate(value, { doc }) {
        const parsed = shippingZoneConfigurationSchema.safeParse({
          order: doc.order,
          locations: value,
          postcodes: doc.postcodes,
          cities: doc.cities,
        });
        return parsed.success ? undefined : parsed.error.issues[0]?.message;
      },
    },
    {
      name: "postcodes",
      label: "Postcode Rules",
      type: "json",
      defaultValue: [],
      access: staffOnlyFieldAccess,
      validate(value, { doc }) {
        const parsed = shippingZoneConfigurationSchema.safeParse({
          order: doc.order,
          locations: doc.locations,
          postcodes: value,
          cities: doc.cities,
        });
        return parsed.success ? undefined : parsed.error.issues[0]?.message;
      },
    },
    {
      name: "cities",
      label: "Cities and Districts",
      description:
        "Enter a JSON array of city or district names. A match must also satisfy the configured locations and postcode rules.",
      type: "json",
      defaultValue: [],
      access: staffOnlyFieldAccess,
      validate(value, { doc }) {
        const parsed = shippingZoneConfigurationSchema.safeParse({
          order: doc.order,
          locations: doc.locations,
          postcodes: doc.postcodes,
          cities: value,
        });
        return parsed.success ? undefined : parsed.error.issues[0]?.message;
      },
    },
  ],
});

export const shippingMethodCollection = defineCollection({
  name: "shipping_method",
  label: "Shipping Methods",
  titleField: "name",
  access: { ...staffOnlyAccess },
  fields: [
    { name: "name", label: "Name", type: "text", required: true, access: staffOnlyFieldAccess },
    {
      name: "zone",
      label: "Zone",
      type: "relation",
      collection: "shipping_zone",
      required: true,
      access: staffOnlyFieldAccess,
    },
    {
      name: "type",
      label: "Type",
      type: "select",
      options: ["flat", "free", "pickup", "weight"],
      required: true,
      access: staffOnlyFieldAccess,
    },
    {
      name: "pickupAcrossZones",
      label: "Offer pickup in narrower matched zones",
      description:
        "Keep this collection point available when the shopper matches both this zone and a more specific zone.",
      type: "boolean",
      defaultValue: false,
      access: staffOnlyFieldAccess,
    },
    {
      name: "pickup",
      label: "Pickup Details",
      description: "Optional public location, instructions, and hours for local pickup.",
      type: "json",
      access: staffOnlyFieldAccess,
      validate(value) {
        return pickupDetailsSchema.nullish().safeParse(value).success
          ? undefined
          : "Enter pickup location, instructions, and hours as text.";
      },
    },
    {
      name: "weightRate",
      label: "Weight Rate",
      description:
        "Set currency, baseMinor and perGramMinor for a built-in weight method. Leave blank for a host-resolved carrier method.",
      type: "json",
      access: staffOnlyFieldAccess,
      validate(value) {
        return optionalWeightShippingRateSchema.safeParse(value).success
          ? undefined
          : "Enter a currency, an integer baseMinor amount, and a non-negative perGramMinor rate.";
      },
    },
    {
      name: "taxStatus",
      label: "Tax status",
      type: "select",
      options: ["taxable", "none"],
      defaultValue: "taxable",
      access: staffOnlyFieldAccess,
    },
    {
      name: "order",
      label: "Order",
      type: "number",
      defaultValue: 0,
      access: staffOnlyFieldAccess,
      validate(value) {
        if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
          return "Enter a non-negative whole-number shipping method order.";
        }
      },
    },
    {
      name: "flatRateAmountMinor",
      label: "Flat Rate Cost (minor units)",
      type: "number",
      defaultValue: 0,
      access: staffOnlyFieldAccess,
      validate(value, { doc }) {
        if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
          return "Enter a non-negative whole-number flat rate cost in minor units.";
        }
        if (
          value > 0 &&
          typeof doc.flatRateCostExpression === "string" &&
          doc.flatRateCostExpression.trim() !== ""
        ) {
          return "Use either the fixed flat-rate cost or a cost formula.";
        }
        if (
          doc.type === "flat" &&
          value > 0 &&
          !catalogCurrencies.some((currency) => currency === doc.flatRateCurrency)
        ) {
          return "Choose the currency for the flat rate cost.";
        }
      },
    },
    {
      name: "flatRateCostExpression",
      label: "Flat Rate Cost Formula",
      type: "text",
      description:
        'Optional formula in store currency units. Supports [qty], [cost], [weight min="…" max="…"], and [fee percent="…" min_fee="…" max_fee="…"]. Weight uses the store measurement unit.',
      access: staffOnlyFieldAccess,
      validate(value, { doc }) {
        if (value === undefined || value === null || value === "") {
          return;
        }
        if (typeof value !== "string" || !isSupportedShippingCostExpression(value)) {
          return "Use a supported formula with [qty], [cost], [weight], or [fee].";
        }
        if (typeof doc.flatRateAmountMinor === "number" && doc.flatRateAmountMinor > 0) {
          return "Use either the fixed flat-rate cost or a cost formula.";
        }
        if (!catalogCurrencies.some((currency) => currency === doc.flatRateCurrency)) {
          return "Choose the currency for the flat rate cost.";
        }
      },
    },
    {
      name: "flatRateCurrency",
      label: "Flat Rate Currency",
      type: "select",
      options: catalogCurrencies,
      access: staffOnlyFieldAccess,
      validate(value, { doc }) {
        const classCosts = flatRateShippingClassSettingsSchema.safeParse({
          flatRateAmountMinor: doc.flatRateAmountMinor,
          flatRateCostExpression: doc.flatRateCostExpression,
          flatRateNoClassAmountMinor: doc.flatRateNoClassAmountMinor,
          flatRateNoClassCostExpression: doc.flatRateNoClassCostExpression,
          flatRateClassCalculation: doc.flatRateClassCalculation,
          flatRateClassCosts: doc.flatRateClassCosts,
        });
        const hasConfiguredCost =
          (typeof doc.flatRateAmountMinor === "number" && doc.flatRateAmountMinor > 0) ||
          (typeof doc.flatRateCostExpression === "string" &&
            doc.flatRateCostExpression.trim() !== "") ||
          (typeof doc.flatRateNoClassAmountMinor === "number" &&
            doc.flatRateNoClassAmountMinor > 0) ||
          (typeof doc.flatRateNoClassCostExpression === "string" &&
            doc.flatRateNoClassCostExpression.trim() !== "") ||
          (classCosts.success &&
            classCosts.data.flatRateClassCosts.some(
              ({ amountMinor, expression }) => (amountMinor ?? 0) > 0 || expression !== undefined,
            ));
        if (
          doc.type === "flat" &&
          hasConfiguredCost &&
          !catalogCurrencies.some((currency) => currency === value)
        ) {
          return "Choose the currency for the flat rate cost.";
        }
      },
    },
    {
      name: "pickupCostMinor",
      label: "Local Pickup Cost (minor units)",
      description: "Optional fixed cost for the entire cart when Type is pickup.",
      type: "number",
      defaultValue: 0,
      access: staffOnlyFieldAccess,
      validate(value, { doc }) {
        if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
          return "Enter a non-negative whole-number pickup cost in minor units.";
        }
        if (
          doc.type === "pickup" &&
          value > 0 &&
          !catalogCurrencies.some((currency) => currency === doc.pickupCurrency)
        ) {
          return "Choose the currency for the local pickup cost.";
        }
      },
    },
    {
      name: "pickupCurrency",
      label: "Local Pickup Currency",
      description: "Required for a non-zero pickup cost when Type is pickup.",
      type: "select",
      options: catalogCurrencies,
      access: staffOnlyFieldAccess,
      validate(value, { doc }) {
        if (value === undefined || value === null || value === "") {
          if (
            doc.type === "pickup" &&
            typeof doc.pickupCostMinor === "number" &&
            doc.pickupCostMinor > 0
          ) {
            return "Choose the currency for the local pickup cost.";
          }
          return;
        }
        if (!catalogCurrencies.some((currency) => currency === value)) {
          return "Choose a supported currency for the local pickup cost.";
        }
      },
    },
    {
      name: "flatRateNoClassAmountMinor",
      label: "No Shipping Class Cost (minor units)",
      type: "number",
      defaultValue: 0,
      access: staffOnlyFieldAccess,
      validate(value, { doc }) {
        if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
          return "Enter a non-negative whole-number no-class cost in minor units.";
        }
        if (
          value > 0 &&
          typeof doc.flatRateNoClassCostExpression === "string" &&
          doc.flatRateNoClassCostExpression.trim() !== ""
        ) {
          return "Use either the fixed no-class cost or a cost formula.";
        }
      },
    },
    {
      name: "flatRateNoClassCostExpression",
      label: "No-Class Cost Formula",
      type: "text",
      description:
        'Optional formula applied to shippable products without a shipping class. Supports [qty], [cost], [weight min="…" max="…"], and [fee].',
      access: staffOnlyFieldAccess,
      validate(value, { doc }) {
        if (value === undefined || value === null || value === "") {
          return;
        }
        if (typeof value !== "string" || !isSupportedShippingCostExpression(value)) {
          return "Use a supported formula with [qty], [cost], [weight], or [fee].";
        }
        if (
          typeof doc.flatRateNoClassAmountMinor === "number" &&
          doc.flatRateNoClassAmountMinor > 0
        ) {
          return "Use either the fixed no-class cost or a cost formula.";
        }
        if (!catalogCurrencies.some((currency) => currency === doc.flatRateCurrency)) {
          return "Choose the currency for the flat rate cost.";
        }
      },
    },
    {
      name: "flatRateClassCalculation",
      label: "Shipping Class Calculation",
      type: "select",
      options: ["class", "order"],
      defaultValue: "class",
      access: staffOnlyFieldAccess,
    },
    {
      name: "flatRateClassCosts",
      label: "Shipping Class Costs",
      type: "json",
      description:
        'Each entry uses amountMinor or expression. Expressions support [qty], [cost], [weight min="…" max="…"], and [fee].',
      defaultValue: [],
      access: staffOnlyFieldAccess,
      validate(value, { doc }) {
        const parsed = flatRateShippingClassSettingsSchema.safeParse({
          flatRateAmountMinor: doc.flatRateAmountMinor,
          flatRateCostExpression: doc.flatRateCostExpression,
          flatRateNoClassAmountMinor: doc.flatRateNoClassAmountMinor,
          flatRateNoClassCostExpression: doc.flatRateNoClassCostExpression,
          flatRateClassCalculation: doc.flatRateClassCalculation,
          flatRateClassCosts: value,
        });
        if (!parsed.success) {
          return parsed.error.issues[0]?.message ?? "Enter valid shipping class costs.";
        }
        const classExpression = parsed.data.flatRateClassCosts.find(
          ({ expression }) => expression && !isSupportedShippingCostExpression(expression),
        )?.expression;
        return classExpression
          ? "Use a supported formula with [qty], [cost], [weight], or [fee]."
          : undefined;
      },
    },
    {
      name: "freeShippingRequirement",
      label: "Free Shipping Requires",
      type: "select",
      options: ["none", "minimum_amount", "coupon", "either", "both"],
      defaultValue: "none",
      access: staffOnlyFieldAccess,
      validate(value, { doc }) {
        if (
          ["minimum_amount", "either", "both"].includes(String(value)) &&
          typeof doc.freeShippingMinimumAmount === "number" &&
          doc.freeShippingMinimumAmount > 0 &&
          !catalogCurrencies.some((currency) => currency === doc.freeShippingCurrency)
        ) {
          return "Choose the currency for the free-shipping minimum.";
        }
      },
    },
    {
      name: "freeShippingMinimumAmount",
      label: "Free Shipping Minimum (minor units)",
      type: "number",
      defaultValue: 0,
      access: staffOnlyFieldAccess,
      validate(value, { doc }) {
        if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
          return "Enter a non-negative whole-number free-shipping minimum.";
        }
        if (
          value > 0 &&
          ["minimum_amount", "either", "both"].includes(String(doc.freeShippingRequirement)) &&
          !catalogCurrencies.some((currency) => currency === doc.freeShippingCurrency)
        ) {
          return "Choose the currency for the free-shipping minimum.";
        }
      },
    },
    {
      name: "freeShippingCurrency",
      label: "Free Shipping Minimum Currency",
      type: "select",
      options: catalogCurrencies,
      access: staffOnlyFieldAccess,
    },
    {
      name: "freeShippingIgnoreDiscounts",
      label: "Evaluate Minimum Before Discounts",
      type: "boolean",
      defaultValue: false,
      access: staffOnlyFieldAccess,
    },
    {
      name: "enabled",
      label: "Enabled",
      type: "boolean",
      defaultValue: true,
      access: staffOnlyFieldAccess,
    },
  ],
});

export const taxRateCollection = defineCollection({
  name: "tax_rate",
  label: "Tax Rates",
  titleField: "name",
  access: { ...staffOnlyAccess, publish: STAFF_ROLES },
  fields: [
    { name: "name", label: "Name", type: "text", required: true, access: staffOnlyFieldAccess },
    {
      name: "country",
      label: "Country",
      type: "text",
      required: true,
      access: staffOnlyFieldAccess,
    },
    { name: "region", label: "Region", type: "text", access: staffOnlyFieldAccess },
    {
      name: "rateBps",
      label: "Rate (basis points)",
      type: "number",
      required: true,
      min: 0,
      validate(value) {
        if (typeof value !== "number" || !Number.isSafeInteger(value)) {
          return "Enter a non-negative whole basis-point value.";
        }
      },
      access: staffOnlyFieldAccess,
    },
    {
      name: "priority",
      label: "Priority",
      type: "number",
      defaultValue: 0,
      min: 0,
      validate(value) {
        if (typeof value !== "number" || !Number.isSafeInteger(value)) {
          return "Enter a non-negative whole-number priority.";
        }
      },
      access: staffOnlyFieldAccess,
    },
    {
      name: "taxClass",
      label: "Tax class",
      description: "Choose the standard class or a published additional class.",
      type: "text",
      input: "taxClass",
      defaultValue: "",
      validate: validateTaxClass,
      access: staffOnlyFieldAccess,
    },
    {
      name: "postcodes",
      label: "Postcodes",
      type: "array",
      defaultValue: [],
      fields: [
        {
          name: "pattern",
          label: "Postcode or range",
          type: "text",
          required: true,
          validate: validateTaxLocation,
          access: staffOnlyFieldAccess,
        },
      ],
      access: staffOnlyFieldAccess,
    },
    {
      name: "cities",
      label: "Cities",
      type: "array",
      defaultValue: [],
      fields: [
        {
          name: "city",
          label: "City",
          type: "text",
          required: true,
          validate: validateTaxLocation,
          access: staffOnlyFieldAccess,
        },
      ],
      access: staffOnlyFieldAccess,
    },
    {
      name: "compound",
      label: "Compound tax",
      type: "boolean",
      defaultValue: false,
      access: staffOnlyFieldAccess,
    },
    {
      name: "shipping",
      label: "Apply to shipping",
      type: "boolean",
      defaultValue: true,
      access: staffOnlyFieldAccess,
    },
  ],
});

export const taxClassCollection = defineCollection({
  name: "tax_class",
  label: "Additional Tax Classes",
  titleField: "name",
  search: { fields: ["name", "slug"] },
  access: { ...staffOnlyAccess, publish: STAFF_ROLES },
  fields: [
    { name: "name", label: "Name", type: "text", required: true, access: staffOnlyFieldAccess },
    {
      name: "slug",
      label: "Class slug",
      type: "text",
      required: true,
      unique: true,
      access: staffOnlyFieldAccess,
      validate(value) {
        if (!isAdditionalTaxClassSlug(value)) {
          return "Enter a unique lowercase slug. The standard class is reserved.";
        }
      },
    },
    {
      name: "order",
      label: "Shipping tax-class priority",
      description:
        "Lower values are considered first when shipping tax is inherited from mixed-class carts.",
      type: "number",
      defaultValue: 0,
      access: staffOnlyFieldAccess,
      validate(value) {
        if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
          return "Enter a non-negative whole-number tax-class priority.";
        }
      },
    },
  ],
});

export const storeSettingsCollection = defineCollection({
  name: "store_settings",
  label: "Store Settings",
  titleField: "key",
  access: { ...staffOnlyAccess },
  fields: [
    {
      name: "key",
      label: "Key",
      type: "text",
      required: true,
      access: staffOnlyFieldAccess,
    },
    {
      name: "valueJson",
      label: "Value JSON",
      description:
        "For catalog_page_size, enter a whole number from 1 to 100. For weight_unit, use kg, g, lbs, or oz. For dimension_unit, use m, cm, mm, in, or yd. For time_zone, use an IANA time zone such as America/New_York. For week_start, use a digit from 0 (Sunday) to 6 (Saturday). For shipping_tax_class, use inherit, standard, or class:<published tax-class slug>. For coupon_calculation, use independent or sequential. For coupon_enabled, use yes or no. For product_reviews_enabled, use yes or no or the private review policy JSON saved by TanCommerce. For stock_display, use the private policy saved by TanCommerce. For tax_enabled, use yes or no. For tax_calculation_based_on, use shipping, billing, or base. For shop_tax_address, enter JSON with country and optional region, postcode, and city. For prices_include_tax, use yes or no. For tax_display_shop and tax_display_cart, choose inclusive or exclusive. For tax_total_display, use single or itemized. For price_display_suffix, enter up to 256 characters. Supported tokens are {price_including_tax} and {price_excluding_tax}.",
      type: "textarea",
      required: false,
      access: staffOnlyFieldAccess,
      validate(value, { doc }) {
        if (value === "" && doc.key !== "shop_tax_address" && doc.key !== "price_display_suffix") {
          return "Value JSON is required.";
        }
        if (
          doc.key === "checkout_payment_selection_required" &&
          value !== "yes" &&
          value !== "no"
        ) {
          return "Choose yes or no for checkout payment selection.";
        }
        if (doc.key === "catalog_page_size" && parseStoreCatalogPageSize(value) === null) {
          return "Choose a whole-number catalog page size from 1 to 100.";
        }
        if (doc.key === "dimension_unit" && !storeDimensionUnitSchema.safeParse(value).success) {
          return "Choose m, cm, mm, in, or yd for the store dimension unit.";
        }
        if (doc.key === "weight_unit" && !storeWeightUnitSchema.safeParse(value).success) {
          return "Choose kg, g, lbs, or oz for the store weight unit.";
        }
        if (doc.key === "time_zone" && !storeTimeZoneSchema.safeParse(value).success) {
          return "Enter a supported IANA time zone such as America/New_York.";
        }
        if (
          doc.key === "week_start" &&
          (typeof value !== "string" ||
            !/^[0-6]$/.test(value) ||
            !storeWeekStartsOnSchema.safeParse(Number(value)).success)
        ) {
          return "Choose a whole-number week start from Sunday (0) through Saturday (6).";
        }
        if (
          doc.key === "shipping_tax_class" &&
          !storeShippingTaxClassValueSchema.safeParse(value).success
        ) {
          return "Choose inherit, standard, or class:<published tax-class slug>.";
        }
        if (doc.key === "coupon_calculation" && value !== "independent" && value !== "sequential") {
          return "Choose independent or sequential coupon calculations.";
        }
        if (doc.key === "coupon_enabled" && value !== "yes" && value !== "no") {
          return "Choose yes or no to enable coupon codes.";
        }
        if (
          doc.key === "product_reviews_enabled" &&
          value !== "yes" &&
          value !== "no" &&
          !parseProductReviewSettingsJson(value)
        ) {
          return "Choose yes or no or a valid private review policy JSON value.";
        }
        if (doc.key === "stock_display" && !parseStockDisplaySettingsJson(value)) {
          return "Choose a valid stock visibility and display policy.";
        }
        if (doc.key === "stock_alerts" && !parseStockAlertSettingsJson(value)) {
          return "Choose valid merchant inventory alert settings.";
        }
        if (doc.key === "stock_hold" && !parseStockHoldSettingsJson(value)) {
          return "Set a positive whole-number stock hold duration in minutes.";
        }
        if (
          doc.key === "tax_calculation_based_on" &&
          value !== "shipping" &&
          value !== "billing" &&
          value !== "base"
        ) {
          return "Choose shipping, billing, or base for the tax calculation address.";
        }
        if (doc.key === "prices_include_tax" && value !== "yes" && value !== "no") {
          return "Choose yes or no to indicate whether catalog prices include tax.";
        }
        if (
          (doc.key === "tax_display_shop" || doc.key === "tax_display_cart") &&
          !taxPriceDisplaySchema.safeParse(value).success
        ) {
          return "Choose inclusive or exclusive to set the storefront price display.";
        }
        if (doc.key === "tax_total_display" && !taxTotalDisplaySchema.safeParse(value).success) {
          return "Choose single or itemized for checkout tax totals.";
        }
        if (
          doc.key === "price_display_suffix" &&
          !priceDisplaySuffixSchema.safeParse(value).success
        ) {
          return "Use at most 256 characters with supported tax price tokens.";
        }
        if (doc.key === "shop_tax_address") {
          if (value === "") {
            return;
          }
          let address: unknown;
          try {
            address = typeof value === "string" ? JSON.parse(value) : null;
          } catch {
            return "Enter the shop tax location as JSON with a two-letter country code.";
          }
          if (!checkoutDestinationSchema.safeParse(address).success) {
            return "Enter the shop tax location as JSON with a two-letter country code.";
          }
        }
      },
    },
  ],
});

export const shopperShippingAddressBookCollection = defineCollection({
  name: "shopper_shipping_address_book",
  label: "Shopper shipping address books",
  titleField: "book",
  system: true,
  access: { read: [], write: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Shopper shipping address books must remain unpublished.");
      }
    },
  },
  fields: [
    {
      name: "book",
      label: "Address book",
      type: "json",
      required: true,
      access: { read: [], write: [] },
    },
  ],
});

export const cartCollection = defineCollection({
  name: "cart",
  label: "Carts",
  titleField: "items",
  system: true,
  access: { read: [], write: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Cart documents must remain unpublished.");
      }
    },
  },
  fields: [
    {
      name: "items",
      label: "Cart Items",
      type: "json",
      required: true,
      access: { read: [], write: [] },
    },
    {
      name: "selectedCurrency",
      label: "Selected Currency",
      // An optional select field defaults to its first option in CMS storage.
      // Legacy carts must have no explicit currency until the shopper chooses one.
      type: "text",
      access: { read: [], write: [] },
    },
    {
      name: "couponCode",
      label: "Applied Coupon Code",
      type: "text",
      access: { read: [], write: [] },
    },
    {
      name: "couponCodes",
      label: "Applied Coupon Codes",
      description: "Private ordered coupon codes for shopper cart repricing.",
      type: "json",
      access: { read: [], write: [] },
    },
    {
      name: "checkoutDestination",
      label: "Checkout Destination",
      type: "json",
      access: { read: [], write: [] },
    },
    {
      name: "billingDestination",
      label: "Billing Destination",
      type: "json",
      access: { read: [], write: [] },
    },
    {
      name: "shippingMethodId",
      label: "Selected Shipping Method",
      type: "text",
      access: { read: [], write: [] },
    },
  ],
});

export const checkoutAttemptCollection = defineCollection({
  name: "checkout_attempt",
  label: "Checkout Attempts",
  titleField: "cartKey",
  system: true,
  access: { read: [], write: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Checkout attempts must remain unpublished.");
      }
    },
  },
  fields: [
    {
      name: "storeId",
      label: "Commerce Store",
      type: "text",
      index: true,
      access: { read: [], write: [] },
    },
    { name: "cartKey", label: "Cart Key", type: "text", required: true, index: true },
    {
      name: "cartRevision",
      label: "Private Confirmed Cart Revision",
      type: "number",
      access: { read: [], write: [] },
    },
    {
      name: "shippingDestination",
      label: "Private Confirmed Shipping Destination",
      type: "json",
      access: { read: [], write: [] },
    },
    {
      name: "shippingStreet",
      label: "Private Confirmed Delivery Street",
      type: "json",
      access: { read: [], write: [] },
    },
    {
      name: "billingCountry",
      label: "Private Confirmed Billing Country",
      type: "text",
      access: { read: [], write: [] },
    },
    {
      name: "placedAt",
      label: "Order Placement Time",
      type: "text",
      access: { read: [], write: [] },
    },
    {
      name: "customerEmail",
      label: "Private Checkout Email",
      type: "email",
      access: { read: [], write: [] },
    },
    {
      name: "customerNote",
      label: "Checkout Note",
      type: "textarea",
      access: { read: [], write: [] },
    },
    { name: "expiresAt", label: "Reservation Expiry", type: "number", required: true },
    { name: "couponCode", label: "Coupon Usage Reservation", type: "text", index: true },
    {
      name: "couponCodes",
      label: "Coupon Usage Reservations",
      description: "Every coupon code reserved by this checkout.",
      type: "json",
      access: { read: [], write: [] },
    },
    { name: "couponUserKey", label: "Private Coupon Shopper Key", type: "text", index: true },
    { name: "variantIds", label: "Reserved Variants", type: "json", required: true },
    {
      name: "stockProductIds",
      label: "Reserved Shared Stock Products",
      type: "json",
      access: { read: [], write: [] },
    },
    { name: "quote", label: "Confirmed Quote", type: "json", required: true },
    {
      name: "stripeTaxCalculation",
      label: "Private Stripe Tax Calculation",
      type: "json",
      access: { read: [], write: [] },
    },
    {
      name: "stripeTaxTransaction",
      label: "Private Stripe Tax Transaction",
      type: "json",
      access: { read: [], write: [] },
    },
    {
      name: "stripeTaxReversals",
      label: "Private Stripe Tax Reversals",
      type: "json",
      access: { read: [], write: [] },
    },
    {
      name: "stockReservations",
      label: "Private Stock Reservation Allocation",
      type: "json",
      access: { read: [], write: [] },
    },
    {
      name: "downloadSnapshot",
      label: "Private Download Snapshot",
      type: "json",
      access: { read: [], write: [] },
    },
    {
      name: "orderCostSnapshot",
      label: "Private Order Cost Snapshot",
      type: "json",
      access: { read: [], write: [] },
    },
    { name: "marketplaceAllocation", label: "Private Marketplace Allocation", type: "json" },
    { name: "marketplaceRouting", label: "Private Marketplace Routing", type: "json" },
    { name: "marketplaceEnabled", label: "Marketplace Checkout", type: "boolean" },
    { name: "providerIdentity", label: "Payment Provider Identity", type: "json" },
    { name: "providerAttempt", label: "Provider Initiation", type: "json" },
    { name: "providerReferenceKey", label: "Provider Reference Key", type: "text", unique: true },
    { name: "providerSessionKey", label: "Provider Session Key", type: "text", unique: true },
    { name: "stripeAccountId", label: "Stripe Account", type: "text", index: true },
    { name: "stripeIdempotencyKey", label: "Stripe Idempotency Key", type: "text", index: true },
    { name: "stripeSessionId", label: "Stripe Session", type: "text", index: true },
    { name: "stripeSessionOptions", label: "Stripe Session Options", type: "json" },
    { name: "releaseReason", label: "Release Reason", type: "text" },
    { name: "shopperKind", label: "Shopper Kind", type: "text" },
    {
      name: "paymentStatus",
      label: "Payment Status",
      type: "select",
      options: ["pending", "paid", "failed", "expired", "no_payment_required"],
      defaultValue: "pending",
    },
    {
      name: "reservationState",
      label: "Reservation State",
      type: "select",
      options: ["held", "released", "consumed"],
      defaultValue: "held",
    },
    {
      name: "posCash",
      label: "Private POS Cash Receipt",
      type: "json",
      access: { read: [], write: [] },
    },
    { name: "completedEffects", label: "Completed Settlement Effects", type: "json" },
  ],
});

const offlinePrivateAccess = {
  read: [],
  write: [],
  create: [],
  update: [],
  publish: [],
  delete: [],
} as const;

function offlinePrivateCollection(
  name: string,
  label: string,
  titleField: string,
  fields: Array<Field>,
) {
  return defineCollection({
    name,
    label,
    titleField,
    system: true,
    access: offlinePrivateAccess,
    hooks: {
      preValidate({ doc }) {
        if (doc.published || doc.publishAt) {
          throw new Error(`${label} records must remain unpublished.`);
        }
      },
    },
    fields,
  });
}

export const offlinePaymentSettingsCollection = offlinePrivateCollection(
  "offline_payment_settings",
  "Offline Payment Settings",
  "method",
  [
    { name: "storeKey", label: "Store Key", type: "text", required: true, index: true },
    {
      name: "method",
      label: "Method",
      type: "select",
      options: ["bank_transfer", "cheque", "cod"],
      required: true,
    },
    { name: "enabled", label: "Enabled", type: "boolean", required: true, defaultValue: false },
    { name: "title", label: "Customer Title", type: "text", required: true },
    { name: "description", label: "Customer Description", type: "text", required: true },
    { name: "instructions", label: "Customer Instructions", type: "text", required: true },
    { name: "bankAccounts", label: "Bank Accounts", type: "json" },
    {
      name: "allowedShippingMethodIds",
      label: "Allowed Shipping Methods",
      type: "json",
      defaultValue: [],
    },
    {
      name: "allowVirtualOrders",
      label: "Allow Virtual Cash on Delivery",
      type: "boolean",
      defaultValue: false,
    },
    {
      name: "revision",
      label: "Settings Revision",
      type: "number",
      required: true,
      defaultValue: 0,
    },
  ],
);

export const offlinePaymentReceiptCollection = offlinePrivateCollection(
  "offline_payment_receipt",
  "Offline Payment Receipts",
  "orderId",
  [
    { name: "orderId", label: "Order", type: "text", required: true, unique: true },
    {
      name: "checkoutAttemptId",
      label: "Checkout Attempt",
      type: "text",
      required: true,
      unique: true,
    },
    {
      name: "method",
      label: "Method",
      type: "select",
      options: ["bank_transfer", "cheque", "cod"],
      required: true,
    },
    {
      name: "outcome",
      label: "Outcome",
      type: "select",
      options: ["cleared", "collected"],
      required: true,
    },
    { name: "amount", label: "Amount (minor units)", type: "number", required: true },
    { name: "currency", label: "Currency", type: "text", required: true },
    { name: "actorId", label: "Recorded By", type: "text", required: true },
    { name: "recordedAt", label: "Recorded At", type: "datetime", required: true },
    { name: "requestId", label: "Request ID", type: "text", required: true, index: true },
  ],
);

export const webhookSubscriptionsCollection = defineCollection({
  name: "webhook_subscriptions",
  label: "Webhook Subscriptions",
  titleField: "storeId",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Webhook subscriptions must remain unpublished.");
      }
    },
  },
  fields: [
    { name: "storeId", label: "Store ID", type: "text", required: true },
    { name: "subscriptions", label: "Subscriptions", type: "json", required: true },
  ],
});

export const commerceWebhookDeliveryCollection = defineCollection({
  name: "commerce_webhook_delivery",
  label: "Commerce Webhook Deliveries",
  titleField: "deliveryId",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Commerce webhook deliveries must remain unpublished.");
      }
    },
  },
  fields: [
    { name: "deliveryId", label: "Delivery ID", type: "text", required: true },
    { name: "checkpoint", label: "Delivery Checkpoint", type: "json", required: true },
  ],
});

export const orderWebhookDeliveryCollection = defineCollection({
  name: "order_webhook_delivery",
  label: "Order Webhook Deliveries",
  titleField: "deliveryId",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Order webhook deliveries must remain unpublished.");
      }
    },
  },
  fields: [
    { name: "deliveryId", label: "Delivery ID", type: "text", required: true },
    { name: "checkpoint", label: "Delivery Checkpoint", type: "json", required: true },
  ],
});

export const providerEventCollection = defineCollection({
  name: "provider_event",
  label: "Provider Events",
  titleField: "deliveryId",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Provider events must remain unpublished.");
      }
    },
  },
  fields: [
    { name: "provider", label: "Provider", type: "text", required: true },
    { name: "marketplace", label: "Marketplace", type: "text", required: true },
    { name: "account", label: "Account", type: "text", required: true },
    {
      name: "environment",
      label: "Environment",
      type: "select",
      options: ["test", "live"],
      required: true,
    },
    { name: "deliveryId", label: "Delivery ID", type: "text", required: true },
    { name: "eventType", label: "Event Type", type: "text", required: true },
    { name: "reference", label: "Reference", type: "text" },
    { name: "bodyDigest", label: "Body Digest", type: "text", required: true },
    { name: "paystackSplitEvidence", label: "Private Split Evidence", type: "json" },
    { name: "paystackDisputeEvidence", label: "Private Dispute Correlation", type: "json" },
    { name: "effectCheckpoints", label: "Verified Effect Checkpoints", type: "json" },
    {
      name: "processingState",
      label: "Processing State",
      type: "select",
      options: ["recorded", "processing", "processed", "needs_review"],
      required: true,
    },
    { name: "work", label: "Recovery Work", type: "json" },
  ],
});

export const marketplaceRefundLedgerCollection = defineCollection({
  name: "marketplace_refund_ledger",
  label: "Marketplace Refund Ledger",
  titleField: "orderId",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Refund ledgers must remain unpublished.");
      }
    },
  },
  fields: [
    { name: "orderId", label: "Order", type: "text", required: true },
    { name: "ledger", label: "Refund State", type: "json", required: true },
  ],
});

export const marketplaceRefundDispatchCollection = defineCollection({
  name: "marketplace_refund_dispatch",
  label: "Marketplace Refund Dispatch",
  titleField: "dispatch",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Refund dispatches must remain unpublished.");
      }
    },
  },
  fields: [{ name: "dispatch", label: "Dispatch State", type: "json", required: true }],
});

export const marketplaceDisputeCollection = defineCollection({
  name: "marketplace_dispute",
  label: "Marketplace Dispute Observations",
  titleField: "observation",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Dispute observations must remain unpublished.");
      }
    },
  },
  fields: [
    { name: "orderId", label: "Order", type: "text", required: true },
    { name: "observation", label: "Dispute Observation", type: "json", required: true },
  ],
});

export const paymentExceptionCollection = defineCollection({
  name: "payment_exception",
  label: "Payment Exceptions",
  titleField: "exception",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Payment exceptions must remain unpublished.");
      }
    },
  },
  fields: [{ name: "exception", label: "Exception State", type: "json", required: true }],
});

export const marketplaceFulfillmentLedgerCollection = defineCollection({
  name: "marketplace_fulfillment_ledger",
  label: "Marketplace Fulfillment Ledger",
  titleField: "orderId",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Fulfillment ledgers must remain unpublished.");
      }
    },
  },
  fields: [
    { name: "orderId", label: "Order", type: "text", required: true },
    { name: "ledger", label: "Fulfillment State", type: "json", required: true },
  ],
});

export const marketplaceSellerMovementCollection = defineCollection({
  name: "marketplace_seller_movement",
  label: "Marketplace Seller Movement",
  titleField: "movement",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Seller movements must remain unpublished.");
      }
    },
  },
  fields: [{ name: "movement", label: "Movement State", type: "json", required: true }],
});

export const marketplaceFlutterwaveMovementCollection = defineCollection({
  name: "marketplace_flutterwave_movement",
  label: "Flutterwave Marketplace Movement",
  titleField: "movement",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Flutterwave movements must remain unpublished.");
      }
    },
  },
  fields: [{ name: "movement", label: "Movement State", type: "json", required: true }],
});

export const marketplaceOnboardingChallengeCollection = defineCollection({
  name: "marketplace_onboarding_challenge",
  label: "Marketplace Onboarding Challenge",
  titleField: "state",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Onboarding challenges must remain unpublished.");
      }
    },
  },
  fields: [{ name: "state", label: "Challenge State", type: "json", required: true }],
});

export const marketplacePolicyCollection = defineCollection({
  name: "marketplace_policy",
  label: "Marketplace Policy",
  titleField: "policy",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Marketplace policies must remain unpublished.");
      }
    },
  },
  fields: [{ name: "policy", label: "Policy State", type: "json", required: true }],
});

export const marketplaceSellerApplicationCollection = defineCollection({
  name: "marketplace_seller_application",
  label: "Marketplace Seller Applications",
  titleField: "displayName",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Seller applications must remain unpublished.");
      }
    },
  },
  fields: [
    { name: "marketplaceId", label: "Marketplace", type: "text", required: true, index: true },
    { name: "status", label: "Status", type: "text", required: true, index: true },
    { name: "displayName", label: "Seller name", type: "text", required: true },
    { name: "application", label: "Application", type: "json", required: true },
  ],
});

export const marketplaceSellerCollection = defineCollection({
  name: "marketplace_seller",
  label: "Marketplace Seller",
  titleField: "seller",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Marketplace seller records must remain unpublished.");
      }
    },
  },
  fields: [{ name: "seller", label: "Seller State", type: "json", required: true }],
});

export const marketplaceAuditCollection = defineCollection({
  name: "marketplace_audit",
  label: "Marketplace Audit",
  titleField: "action",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Marketplace audit records must remain unpublished.");
      }
    },
  },
  fields: [
    { name: "marketplaceId", label: "Marketplace", type: "text", required: true, index: true },
    { name: "action", label: "Action", type: "text", required: true, index: true },
    { name: "at", label: "Occurred At", type: "number", required: true, index: true },
    { name: "event", label: "Redacted Audit Event", type: "json", required: true },
  ],
});

export const marketplaceAuditHoldCollection = defineCollection({
  name: "marketplace_audit_hold",
  label: "Marketplace Audit Holds",
  titleField: "targetAuditId",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Marketplace audit holds must remain unpublished.");
      }
    },
  },
  fields: [
    { name: "marketplaceId", label: "Marketplace", type: "text", required: true, index: true },
    { name: "targetAuditId", label: "Audit Record", type: "text", required: true, index: true },
    { name: "active", label: "Active", type: "boolean", required: true, index: true },
    { name: "changedAt", label: "Changed At", type: "number", required: true },
  ],
});

export const marketplaceSellerAccountCollection = defineCollection({
  name: "marketplace_seller_account",
  label: "Marketplace Seller Account",
  titleField: "association",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Seller associations must remain unpublished.");
      }
    },
  },
  fields: [{ name: "association", label: "Association", type: "json", required: true }],
});

export const stripeOrderDisputeCollection = defineCollection({
  name: "stripe_order_dispute",
  label: "Stripe Payment Dispute Observations",
  titleField: "disputeId",
  system: true,
  access: { read: [], write: [], publish: [], delete: [] },
  fields: [
    { name: "disputeId", label: "Dispute", type: "text", required: true, index: true },
    { name: "orderId", label: "Order", type: "text", index: true },
    { name: "marketplaceId", label: "Marketplace", type: "text", index: true },
    { name: "subscriptionId", label: "Stripe Subscription", type: "text", index: true },
    { name: "invoiceId", label: "Stripe Invoice", type: "text" },
    { name: "invoiceKind", label: "Invoice Kind", type: "select", options: ["signup", "renewal"] },
    { name: "stripeAccountId", label: "Stripe Account", type: "text", required: true },
    { name: "livemode", label: "Live Mode", type: "boolean", required: true },
    { name: "eventId", label: "Stripe Event", type: "text", required: true },
    { name: "eventCreated", label: "Stripe Event Time", type: "number", required: true },
    { name: "status", label: "Stripe Dispute Status", type: "text", required: true },
    { name: "reason", label: "Stripe Dispute Reason", type: "text" },
    { name: "amount", label: "Disputed Amount (minor units)", type: "number", required: true },
    { name: "currency", label: "Currency", type: "text", required: true },
    { name: "evidenceDueAt", label: "Evidence Deadline", type: "text" },
  ],
});

export const stripeConnectPayoutCollection = defineCollection({
  name: "stripe_connect_payout",
  label: "Stripe Connect Payout",
  titleField: "sellerId",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Stripe Connect payouts must remain unpublished.");
      }
    },
  },
  fields: [
    { name: "sellerId", label: "Seller", type: "text", required: true, index: true },
    { name: "payout", label: "Payout", type: "json", required: true },
  ],
});

export const paymentConfirmationCollection = defineCollection({
  name: "payment_confirmation",
  label: "Payment Confirmations",
  titleField: "stripeEventId",
  system: true,
  access: { read: [], write: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Payment confirmations must remain unpublished.");
      }
    },
  },
  fields: [
    { name: "stripeEventId", label: "Stripe Event", type: "text", required: true },
    { name: "providerEventIdentity", label: "Provider Event Identity", type: "json" },
    { name: "stripeAccountId", label: "Stripe Account", type: "text", required: true },
    {
      name: "checkoutAttemptId",
      label: "Checkout Attempt",
      type: "text",
      required: true,
      index: true,
    },
    { name: "stripeSessionId", label: "Stripe Session", type: "text", required: true },
    { name: "stripePaymentIntentId", label: "Stripe Payment Intent", type: "text" },
    { name: "stripePaidEventAt", label: "Stripe Paid Event Time", type: "text" },
    { name: "amount", label: "Amount", type: "number" },
    { name: "currency", label: "Currency", type: "text" },
    { name: "livemode", label: "Live Mode", type: "boolean" },
    { name: "diagnostic", label: "Capture Diagnostic", type: "json" },
    {
      name: "outcome",
      label: "Outcome",
      type: "select",
      options: ["pending", "paid", "failed", "expired"],
      required: true,
    },
    {
      name: "processingState",
      label: "Processing State",
      type: "select",
      options: ["awaiting_attempt", "awaiting_session", "pending", "processed", "ignored"],
      required: true,
    },
  ],
});

export const orderCollection = defineCollection({
  name: "order",
  label: "Orders",
  titleField: "orderNumber",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Orders must remain unpublished.");
      }
    },
  },
  fields: [
    { name: "shopperKind", label: "Shopper Kind", type: "text" },
    {
      name: "salesChannel",
      label: "Sales Channel",
      type: "select",
      options: ["online", "pos"],
      defaultValue: "online",
    },
    {
      name: "posStoreId",
      label: "Private POS Store",
      type: "text",
      index: true,
      access: { read: [], write: [] },
    },
    {
      name: "posLocationId",
      label: "Private POS Location",
      type: "text",
      index: true,
      access: { read: [], write: [] },
    },
    {
      name: "posCash",
      label: "Private POS Cash Receipt",
      type: "json",
      access: { read: [], write: [] },
    },
    {
      name: "placedAt",
      label: "Order Placement Time",
      type: "text",
      access: { read: [], write: [] },
    },
    {
      name: "paidAt",
      label: "Verified Payment Recorded At",
      type: "text",
      access: { read: [], write: [] },
    },
    {
      name: "orderNumber",
      label: "Order Number",
      type: "text",
      required: true,
    },
    {
      name: "customerEmail",
      label: "Customer Email",
      type: "email",
    },
    {
      name: "customerNote",
      label: "Checkout Note",
      type: "textarea",
      access: { read: [], write: [] },
    },
    {
      name: "checkoutAttemptId",
      label: "Checkout Attempt",
      type: "text",
      required: true,
      unique: true,
    },
    {
      name: "merchantReference",
      label: "Merchant Reference",
      type: "text",
      access: { read: [], write: [] },
    },
    {
      name: "merchantReferenceUpdatedAt",
      label: "Reference Updated At",
      type: "text",
      access: { read: [], write: [] },
    },
    {
      name: "merchantReferenceUpdatedBy",
      label: "Reference Updated By",
      type: "text",
      access: { read: [], write: [] },
    },
    {
      name: "historicalRefund",
      label: "Private Historical Refund",
      type: "json",
      access: { read: [], write: [] },
    },
    {
      name: "historicalRefundKey",
      label: "Private Historical Refund Key",
      type: "text",
      index: true,
      access: { read: [], write: [] },
    },
    {
      name: "historicalRefundSourceKey",
      label: "Private Historical Refund Source Key",
      type: "text",
      index: true,
      access: { read: [], write: [] },
    },
    {
      name: "historicalPayment",
      label: "Private Historical Payment",
      type: "json",
      access: { read: [], write: [] },
    },
    {
      name: "historicalPaymentKey",
      label: "Private Historical Payment Key",
      type: "text",
      index: true,
      access: { read: [], write: [] },
    },
    {
      name: "historicalShipping",
      label: "Private Historical Shipping",
      type: "json",
      access: { read: [], write: [] },
    },
    {
      name: "migrationShopperKey",
      label: "Private Migrated Account Key",
      type: "text",
      index: true,
      access: { read: [], write: [] },
    },
    {
      name: "migrationIdentity",
      label: "Private Migration Identity",
      type: "json",
      access: { read: [], write: [] },
    },
    { name: "amount", label: "Total (minor units)", type: "number", required: true },
    {
      name: "carrierShipmentReferences",
      label: "Carrier Shipment References",
      type: "json",
      access: { read: [], write: [] },
    },
    {
      name: "carrierShipments",
      label: "Carrier Shipments",
      type: "json",
      access: { read: [], write: [] },
    },
    {
      name: "fulfillmentLedger",
      label: "Fulfillment Ledger",
      type: "json",
      access: { read: [], write: [] },
    },
    { name: "pricingSnapshot", label: "Confirmed Pricing Snapshot", type: "json" },
    {
      name: "refundedAmount",
      label: "Recorded Refund Total (minor units)",
      type: "number",
      access: { read: [], write: [] },
    },
    {
      name: "refundLedger",
      label: "Refund Ledger",
      type: "json",
      access: { read: [], write: [] },
    },
    {
      name: "marketplaceRefundedAmount",
      label: "Confirmed Marketplace Refunds (minor units)",
      type: "number",
    },
    { name: "currency", label: "Currency", type: "text", required: true },
    {
      name: "stripePaymentIntentId",
      label: "Stripe Payment Intent",
      type: "text",
      unique: true,
    },
    { name: "providerPaymentIdentity", label: "Provider Payment Identity", type: "json" },
    { name: "providerPaymentKey", label: "Provider Payment Key", type: "text", unique: true },
    { name: "marketplaceSettlementEventId", label: "Marketplace Settlement Event", type: "text" },
    { name: "offlineStoreKey", label: "Offline Payment Store Key", type: "text" },
    { name: "offlinePayment", label: "Offline Payment Snapshot", type: "json" },
    { name: "items", label: "Confirmed Items", type: "json", required: true },
    {
      name: "downloadSnapshot",
      label: "Private Download Snapshot",
      type: "json",
      access: { read: [] },
    },
    {
      name: "fulfillmentStatus",
      label: "Fulfillment Status",
      type: "select",
      options: ["ready", "exception"],
      required: true,
    },
    {
      name: "status",
      label: "Status",
      type: "select",
      options: [
        "pending",
        "on-hold",
        "processing",
        "paid",
        "fulfilled",
        "cancelled",
        "refunded",
        "partially_refunded",
      ],
      defaultValue: "pending",
    },
    {
      name: "paymentStatus",
      label: "Payment Status",
      type: "select",
      options: [
        "unpaid",
        "authorized",
        "paid",
        "no_payment_required",
        "failed",
        "refunded",
        "partially_refunded",
      ],
      defaultValue: "unpaid",
    },
  ],
});

/** Order notes are readable only through host-authorized order operations. */
export const orderNoteCollection = defineCollection({
  name: "order_note",
  label: "Order Notes",
  titleField: "note",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Order notes must remain unpublished.");
      }
    },
  },
  fields: [
    {
      name: "orderId",
      label: "Order",
      type: "text",
      required: true,
      index: true,
      access: privateOrderNoteFieldAccess,
    },
    {
      name: "authorId",
      label: "Staff Author",
      type: "text",
      required: true,
      access: privateOrderNoteFieldAccess,
    },
    {
      name: "note",
      label: "Internal Note",
      type: "textarea",
      required: true,
      access: privateOrderNoteFieldAccess,
    },
    {
      name: "createdAt",
      label: "Created At",
      type: "datetime",
      required: true,
      access: privateOrderNoteFieldAccess,
    },
    {
      name: "noteSortKey",
      label: "Private Note Order Key",
      type: "text",
      required: true,
      index: true,
      access: privateOrderNoteFieldAccess,
    },
  ],
});

/** Customer-visible order notes use a separate private record and delivery path. */
export const customerOrderNoteCollection = defineCollection({
  name: "customer_order_note",
  label: "Customer Order Notes",
  titleField: "note",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Customer order notes must remain unpublished.");
      }
    },
  },
  fields: [
    {
      name: "orderId",
      label: "Order",
      type: "text",
      required: true,
      index: true,
      access: privateOrderNoteFieldAccess,
    },
    {
      name: "authorId",
      label: "Staff Author",
      type: "text",
      required: true,
      access: privateOrderNoteFieldAccess,
    },
    {
      name: "note",
      label: "Customer Note",
      type: "textarea",
      required: true,
      access: privateOrderNoteFieldAccess,
    },
    {
      name: "recipientEmail",
      label: "Order Contact Email",
      type: "email",
      required: true,
      access: privateOrderNoteFieldAccess,
    },
    {
      name: "createdAt",
      label: "Created At",
      type: "datetime",
      required: true,
      access: privateOrderNoteFieldAccess,
    },
    {
      name: "noteSortKey",
      label: "Private Customer Note Order Key",
      type: "text",
      required: true,
      index: true,
      access: privateOrderNoteFieldAccess,
    },
  ],
});

/** Delayed review invitations are private bearer-link records, never CMS content. */
export const productReviewRequestCollection = defineCollection({
  name: "product_review_request",
  label: "Product Review Requests",
  titleField: "orderId",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Product review requests must remain unpublished.");
      }
    },
  },
  fields: [
    {
      name: "storeId",
      label: "Store",
      type: "text",
      required: true,
      index: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "orderId",
      label: "Order",
      type: "text",
      required: true,
      index: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "token",
      label: "Private Review Link Token",
      type: "text",
      required: true,
      unique: true,
      index: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "dueAt",
      label: "Scheduled Time",
      type: "number",
      required: true,
      index: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "nextAttemptAt",
      label: "Next Attempt",
      type: "number",
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "leaseUntil",
      label: "Delivery Lease",
      type: "number",
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "attempts",
      label: "Delivery Attempts",
      type: "number",
      required: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "status",
      label: "Delivery State",
      type: "select",
      options: ["queued", "sending", "sent", "cancelled", "completed", "skipped", "failed"],
      required: true,
      index: true,
      access: privateReviewRequestFieldAccess,
    },
    { name: "sentAt", label: "Sent At", type: "number", access: privateReviewRequestFieldAccess },
  ],
});

/** Private durable delivery queue for merchant inventory notices. */
export const stockAlertDeliveryCollection = defineCollection({
  name: "stock_alert_delivery",
  label: "Stock Alert Deliveries",
  titleField: "variantId",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Stock alert deliveries must remain unpublished.");
      }
    },
  },
  fields: [
    {
      name: "storeId",
      label: "Store",
      type: "text",
      required: true,
      index: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "variantId",
      label: "Variant",
      type: "text",
      index: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "stockProductId",
      label: "Shared stock product",
      type: "text",
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "productName",
      label: "Product Name",
      type: "text",
      required: true,
      access: privateReviewRequestFieldAccess,
    },
    { name: "sku", label: "SKU", type: "text", access: privateReviewRequestFieldAccess },
    {
      name: "kind",
      label: "Alert Kind",
      type: "select",
      options: ["low_stock", "no_stock", "backorder"],
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "orderId",
      label: "Backorder Order",
      type: "text",
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "orderNumber",
      label: "Backorder Order Number",
      type: "text",
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "inventory",
      label: "Inventory",
      type: "number",
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "threshold",
      label: "Threshold",
      type: "number",
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "backorderedQuantity",
      label: "Backordered Quantity",
      type: "number",
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "recipients",
      label: "Private Recipients",
      type: "json",
      required: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "status",
      label: "Delivery State",
      type: "select",
      options: ["queued", "sending", "sent", "failed"],
      required: true,
      index: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "attempts",
      label: "Attempts",
      type: "number",
      required: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "createdAt",
      label: "Created At",
      type: "number",
      required: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "nextAttemptAt",
      label: "Next Attempt At",
      type: "number",
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "leaseUntil",
      label: "Delivery Lease Until",
      type: "number",
      access: privateReviewRequestFieldAccess,
    },
    { name: "sentAt", label: "Sent At", type: "number", access: privateReviewRequestFieldAccess },
  ],
});

/** Private durable delivery queue for customer backorder notices. */
export const customerBackorderDeliveryCollection = defineCollection({
  name: "customer_backorder_delivery",
  label: "Customer Backorder Deliveries",
  titleField: "orderNumber",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Customer backorder deliveries must remain unpublished.");
      }
    },
  },
  fields: [
    {
      name: "storeId",
      label: "Store",
      type: "text",
      required: true,
      index: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "orderId",
      label: "Order",
      type: "text",
      required: true,
      index: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "orderNumber",
      label: "Order Number",
      type: "text",
      required: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "recipientEmail",
      label: "Private Shopper Email",
      type: "email",
      required: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "items",
      label: "Backordered Items",
      type: "json",
      required: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "status",
      label: "Delivery State",
      type: "select",
      options: ["queued", "sending", "sent", "failed", "disabled"],
      required: true,
      index: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "attempts",
      label: "Attempts",
      type: "number",
      required: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "createdAt",
      label: "Created At",
      type: "number",
      required: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "nextAttemptAt",
      label: "Next Attempt At",
      type: "number",
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "leaseUntil",
      label: "Delivery Lease Until",
      type: "number",
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "sentAt",
      label: "Sent At",
      type: "number",
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "disabledAt",
      label: "Disabled At",
      type: "number",
      access: privateReviewRequestFieldAccess,
    },
  ],
});

/** Private durable queue and bounded result store for staff report CSV exports. */
export const productSalesReportCsvExportJobCollection = defineCollection({
  name: "product_sales_report_csv_export_job",
  label: "Staff Report CSV Export Jobs",
  titleField: "requesterId",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Product sales CSV export jobs must remain unpublished.");
      }
    },
  },
  fields: [
    {
      name: "storeId",
      label: "Store",
      type: "text",
      required: true,
      index: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "requesterId",
      label: "Requesting Staff User",
      type: "text",
      required: true,
      index: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "requestKey",
      label: "Private Request Idempotency Key",
      type: "text",
      required: true,
      unique: true,
      index: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "reportKind",
      label: "Report Kind",
      type: "select",
      options: ["product", "category", "downloads", "orders"],
      default: "product",
      index: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "requestData",
      label: "Private Report Filters",
      type: "json",
      required: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "orderIds",
      label: "Authorized Export Order IDs",
      type: "json",
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "reportUrl",
      label: "Authenticated Report URL",
      type: "text",
      required: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "status",
      label: "Job State",
      type: "select",
      options: ["queued", "processing", "ready", "failed", "expired"],
      required: true,
      index: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "attempts",
      label: "Processing Attempts",
      type: "number",
      required: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "nextAttemptAt",
      label: "Next Processing Attempt",
      type: "number",
      index: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "leaseUntil",
      label: "Processing Lease",
      type: "number",
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "csv",
      label: "Private CSV Result",
      type: "textarea",
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "fileName",
      label: "CSV File Name",
      type: "text",
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "rowCount",
      label: "CSV Row Count",
      type: "number",
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "complete",
      label: "Report Completeness",
      type: "boolean",
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "createdAt",
      label: "Created At",
      type: "number",
      required: true,
      index: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "completedAt",
      label: "Completed At",
      type: "number",
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "expiresAt",
      label: "Expires At",
      type: "number",
      index: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "mailStatus",
      label: "Email State",
      type: "select",
      options: ["pending", "sending", "sent", "failed"],
      required: true,
      index: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "mailAttempts",
      label: "Email Attempts",
      type: "number",
      required: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "mailNextAttemptAt",
      label: "Next Email Attempt",
      type: "number",
      index: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "mailLeaseUntil",
      label: "Email Lease",
      type: "number",
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "failureCode",
      label: "Failure Code",
      type: "select",
      options: ["none", "row_limit", "authorization_revoked", "processing", "email"],
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "published",
      label: "Published",
      type: "boolean",
      required: true,
      defaultValue: false,
      access: privateReviewRequestFieldAccess,
    },
  ],
});

/** Private double-opt-in records for shopper-requested stock notifications. */
export const productStockNotificationCollection = defineCollection({
  name: "product_stock_notification",
  label: "Product Stock Notifications",
  titleField: "variantId",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Product stock notifications must remain unpublished.");
      }
    },
  },
  fields: [
    {
      name: "storeId",
      label: "Store",
      type: "text",
      required: true,
      index: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "variantId",
      label: "Variant",
      type: "text",
      required: true,
      index: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "email",
      label: "Private Shopper Email",
      type: "email",
      required: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "token",
      label: "Private Action Token",
      type: "text",
      required: true,
      unique: true,
      index: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "status",
      label: "Notification State",
      type: "select",
      options: [
        "pending_confirmation",
        "confirmation_sent",
        "active",
        "queued",
        "sending",
        "sent",
        "unsubscribed",
        "failed",
      ],
      required: true,
      index: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "attempts",
      label: "Delivery Attempts",
      type: "number",
      required: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "createdAt",
      label: "Created At",
      type: "number",
      required: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "confirmedAt",
      label: "Confirmed At",
      type: "number",
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "confirmationSentAt",
      label: "Confirmation Sent At",
      type: "number",
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "sentAt",
      label: "Notification Sent At",
      type: "number",
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "nextAttemptAt",
      label: "Next Attempt",
      type: "number",
      index: true,
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "leaseUntil",
      label: "Delivery Lease",
      type: "number",
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "stockTransitionAt",
      label: "Stock Transition At",
      type: "number",
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "deliveryKind",
      label: "Private Delivery Kind",
      type: "select",
      options: ["confirmation", "restock"],
      access: privateReviewRequestFieldAccess,
    },
  ],
});

function privateRecoveryCollection(name: string, label: string) {
  return defineCollection({
    name,
    label,
    titleField: "recovery",
    system: true,
    access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
    hooks: {
      preValidate({ doc }) {
        if (doc.published || doc.publishAt) {
          throw new Error("Recovery records must remain unpublished.");
        }
      },
    },
    fields: [{ name: "recovery", label: "Private Recovery State", type: "json", required: true }],
  });
}

/** Withdrawal requests contain private contact details and are never public CMS content. */
export const orderWithdrawalCollection = defineCollection({
  name: "order_withdrawal_request",
  label: "Order Withdrawal Requests",
  titleField: "withdrawal",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Withdrawal requests must remain unpublished.");
      }
    },
  },
  fields: [
    {
      name: "storeId",
      label: "Store",
      type: "text",
      required: true,
      index: true,
      access: privateOrderNoteFieldAccess,
    },
    {
      name: "withdrawal",
      label: "Private Withdrawal Request",
      type: "json",
      required: true,
      access: privateOrderNoteFieldAccess,
    },
  ],
});

export const guestOrderRecoveryCollections = [
  privateRecoveryCollection("guest_order_recovery_request", "Guest Recovery Requests"),
  privateRecoveryCollection("guest_order_recovery_link", "Guest Recovery Links"),
  privateRecoveryCollection("guest_order_recovery_grant", "Guest Recovery Grants"),
] as const;

export const orderItemCollection = defineCollection({
  name: "order_item",
  label: "Order Items",
  titleField: "sku",
  access: { ...privateCommerceAccess },
  fields: [
    {
      name: "order",
      label: "Order",
      type: "relation",
      collection: "order",
      required: true,
    },
    { name: "product", label: "Product", type: "relation", collection: "product" },
    {
      name: "variant",
      label: "Variant",
      type: "relation",
      collection: "product_variant",
    },
    { name: "sku", label: "SKU", type: "text", required: true },
    { name: "quantity", label: "Quantity", type: "number", required: true },
    {
      name: "unitAmount",
      label: "Unit Amount",
      type: "number",
      required: true,
    },
    { name: "currency", label: "Currency", type: "text", required: true },
  ],
});

export const refundCollection = defineCollection({
  name: "refund",
  label: "Refunds",
  titleField: "refundId",
  access: { ...privateCommerceAccess },
  fields: [
    {
      name: "order",
      label: "Order",
      type: "relation",
      collection: "order",
      required: true,
    },
    {
      name: "refundId",
      label: "Provider Refund ID",
      type: "text",
      required: true,
    },
    {
      name: "amountCents",
      label: "Amount (cents)",
      type: "number",
      required: true,
    },
    { name: "currency", label: "Currency", type: "text", required: true },
    { name: "reason", label: "Reason", type: "textarea" },
  ],
});

export const customerCollection = defineCollection({
  name: "customer",
  label: "Customers",
  titleField: "email",
  access: { ...privateCommerceAccess },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Customer records must remain unpublished.");
      }
    },
  },
  fields: [
    { name: "email", label: "Email", type: "email", required: true, access: staffOnlyFieldAccess },
    { name: "name", label: "Name", type: "text", access: staffOnlyFieldAccess },
    {
      name: "stripeCustomerId",
      label: "Stripe Customer ID",
      type: "text",
      access: staffOnlyFieldAccess,
    },
  ],
});

export const savedCartItemsCollection = defineCollection({
  name: "saved_cart_items",
  label: "Saved Cart Items",
  titleField: "ownerKey",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Saved cart items must remain unpublished.");
      }
    },
  },
  fields: [
    { name: "ownerKey", label: "Owner key", type: "text", required: true },
    { name: "saved", label: "Saved items", type: "json", required: true },
  ],
});

export const shopperProductListsCollection = defineCollection({
  name: "shopper_product_lists",
  label: "Shopper Product Lists",
  titleField: "ownerKey",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Shopper product lists must remain unpublished.");
      }
    },
  },
  fields: [
    { name: "ownerKey", label: "Owner key", type: "text", required: true },
    { name: "lists", label: "Lists", type: "json", required: true },
  ],
});

export const ucpReplayCollection = defineCollection({
  name: "ucp_replay",
  label: "UCP Replay Records",
  titleField: "keyHash",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("UCP replay records must remain unpublished.");
      }
    },
  },
  fields: [
    { name: "keyHash", label: "Key hash", type: "text", required: true },
    { name: "requestHash", label: "Request hash", type: "text", required: true },
    { name: "claim", label: "Claim", type: "text", required: true },
    { name: "state", label: "State", type: "text", required: true },
    { name: "response", label: "Response", type: "json" },
  ],
});

export const customerAddressCollection = defineCollection({
  name: "customer_address",
  label: "Customer Addresses",
  titleField: "label",
  access: { ...privateCommerceAccess },
  fields: [
    {
      name: "customer",
      label: "Customer",
      type: "relation",
      collection: "customer",
      required: true,
    },
    { name: "label", label: "Label", type: "text", defaultValue: "default" },
    { name: "line1", label: "Line 1", type: "text", required: true },
    { name: "city", label: "City", type: "text", required: true },
    { name: "postal", label: "Postal Code", type: "text" },
    { name: "country", label: "Country", type: "text", required: true },
  ],
});

export const stripeBillingRecordCollection = defineCollection({
  name: "stripe_billing_record",
  label: "Stripe Billing Records",
  titleField: "recordKey",
  access: { ...privateCommerceAccess },
  fields: [
    { name: "recordKey", label: "Record key", type: "text", required: true },
    { name: "data", label: "Billing data", type: "json", required: true },
  ],
});

/** Private durable delivery state for Stripe subscription renewal reminders. */
export const subscriptionRenewalReminderCollection = defineCollection({
  name: "subscription_renewal_reminder",
  label: "Subscription Renewal Reminders",
  titleField: "reminderKey",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Subscription reminders must remain unpublished.");
      }
    },
  },
  fields: [
    { name: "reminderKey", label: "Reminder Key", type: "text", required: true, index: true },
    { name: "accountKey", label: "Stripe Account Key", type: "text", required: true, index: true },
    { name: "stripeSubscriptionId", label: "Stripe Subscription ID", type: "text", required: true },
    { name: "stripeCustomerId", label: "Stripe Customer ID", type: "text", required: true },
    { name: "signupId", label: "Subscription Signup ID", type: "text", required: true },
    { name: "email", label: "Private Shopper Email", type: "email", required: true },
    { name: "billingCountrySnapshot", label: "Billing Country Snapshot", type: "text" },
    { name: "renewalAt", label: "Renewal Time", type: "number", required: true, index: true },
    { name: "dueAt", label: "Scheduled Time", type: "number", required: true, index: true },
    { name: "leadDays", label: "Reminder Lead Days", type: "number", required: true },
    { name: "sequence", label: "Reminder Sequence", type: "number", required: true },
    {
      name: "idempotencyKey",
      label: "Delivery Idempotency Key",
      type: "text",
      required: true,
      unique: true,
    },
    { name: "status", label: "Delivery State", type: "text", required: true, index: true },
    { name: "attempts", label: "Delivery Attempts", type: "number", required: true },
    { name: "nextAttemptAt", label: "Next Attempt", type: "number", index: true },
    { name: "leaseUntil", label: "Delivery Lease", type: "number" },
    { name: "sentAt", label: "Sent Time", type: "number" },
    { name: "coolingOffDeadlineAt", label: "Cooling-Off Deadline", type: "number" },
    { name: "manualCoolingOff", label: "Manual Cooling-Off Notice", type: "boolean" },
    { name: "requestedBy", label: "Requesting Staff Actor", type: "text" },
  ],
});

export const subscriptionCollection = defineCollection({
  name: "subscription",
  label: "Subscriptions",
  titleField: "stripeSubscriptionId",
  access: { ...privateCommerceAccess },
  fields: [
    {
      name: "customer",
      label: "Customer",
      type: "relation",
      collection: "customer",
      required: true,
    },
    {
      name: "stripeSubscriptionId",
      label: "Stripe Subscription ID",
      type: "text",
      required: true,
    },
    {
      name: "status",
      label: "Status",
      type: "select",
      options: ["trialing", "active", "past_due", "paused", "cancelled", "expired"],
      required: true,
    },
  ],
});

export const subscriptionInvoiceCollection = defineCollection({
  name: "subscription_invoice",
  label: "Subscription Invoices",
  titleField: "stripeInvoiceId",
  access: { ...privateCommerceAccess },
  fields: [
    {
      name: "subscription",
      label: "Subscription",
      type: "relation",
      collection: "subscription",
      required: true,
    },
    {
      name: "stripeInvoiceId",
      label: "Stripe Invoice ID",
      type: "text",
      required: true,
    },
    {
      name: "status",
      label: "Status",
      type: "select",
      options: ["draft", "open", "paid", "void", "uncollectible"],
      required: true,
    },
    {
      name: "amountCents",
      label: "Amount (cents)",
      type: "number",
      required: true,
    },
    { name: "currency", label: "Currency", type: "text", required: true },
  ],
});

export const reviewCollection = defineCollection({
  name: "review",
  label: "Reviews",
  titleField: "title",
  access: { ...privateCommerceAccess, publish: STAFF_ROLES },
  admin: {
    columns: ["product", "rating", "status", "verifiedBuyer", "submittedAt"],
    defaultSort: { field: "submittedAt", dir: "desc" },
  },
  hooks: {
    preValidate({ doc }) {
      if (doc.published === true && doc.status !== "approved") {
        throw new Error("Only approved reviews can be published.");
      }
    },
  },
  fields: [
    {
      name: "product",
      label: "Product",
      type: "relation",
      collection: "product",
      required: true,
      access: staffOnlyFieldAccess,
    },
    {
      name: "title",
      label: "Title",
      type: "text",
      access: staffOnlyFieldAccess,
      validate(value) {
        if (
          value !== undefined &&
          value !== null &&
          value !== "" &&
          (typeof value !== "string" || value.trim().length === 0 || value.trim().length > 300)
        ) {
          return "Review titles must be 300 characters or fewer.";
        }
      },
    },
    {
      name: "body",
      label: "Body",
      type: "textarea",
      required: false,
      access: staffOnlyFieldAccess,
      validate(value) {
        if (
          value !== undefined &&
          value !== null &&
          value !== "" &&
          (typeof value !== "string" || value.trim().length > 10_000)
        ) {
          return "Review text must be 10,000 characters or fewer.";
        }
      },
    },
    {
      name: "merchantReply",
      label: "Store reply",
      type: "textarea",
      access: staffOnlyFieldAccess,
      validate(value) {
        if (
          value !== undefined &&
          value !== null &&
          (typeof value !== "string" || value.trim().length > 10_000)
        ) {
          return "Store replies must be 10,000 characters or fewer.";
        }
      },
    },
    {
      name: "rating",
      label: "Rating (0 means no star rating)",
      type: "number",
      access: staffOnlyFieldAccess,
      validate(value) {
        if (value === 0 || value === undefined || value === null || value === "") {
          return;
        }
        if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 5) {
          return "Choose a whole-number rating from 1 to 5.";
        }
      },
    },
    {
      name: "status",
      label: "Status",
      type: "select",
      options: ["pending", "approved", "rejected", "spam"],
      defaultValue: "pending",
      access: staffOnlyFieldAccess,
    },
    {
      name: "verifiedBuyer",
      label: "Verified Buyer",
      type: "boolean",
      defaultValue: false,
      access: { read: STAFF_ROLES, write: [] },
    },
    {
      name: "orderId",
      label: "Private Source Order",
      type: "text",
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "variantId",
      label: "Private Source Variant",
      type: "text",
      access: privateReviewRequestFieldAccess,
    },
    {
      name: "submittedAt",
      label: "Submitted At",
      type: "text",
      access: { read: STAFF_ROLES, write: [] },
      validate(value) {
        if (
          value !== undefined &&
          value !== null &&
          value !== "" &&
          (typeof value !== "string" || !Number.isFinite(Date.parse(value)))
        ) {
          return "Review submission time must be a valid date.";
        }
      },
    },
    {
      name: "authorKey",
      label: "Private Shopper Key",
      type: "text",
      access: { read: [], write: [] },
    },
  ],
});

export const reviewSummaryCollection = defineCollection({
  name: "review_summary",
  label: "Review Summaries",
  titleField: "product",
  access: { ...publicCatalogAccess },
  fields: [
    {
      name: "product",
      label: "Product",
      type: "relation",
      collection: "product",
      required: true,
    },
    {
      name: "averageRating",
      label: "Average Rating",
      type: "number",
      required: true,
    },
    { name: "count", label: "Count", type: "number", required: true },
  ],
});

export const abandonedCartReminderCollection = defineCollection({
  name: "abandoned_cart_reminder",
  label: "Abandoned Cart Reminders",
  titleField: "cartId",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Cart reminders must remain unpublished.");
      }
    },
  },
  fields: [
    { name: "cartId", label: "Cart ID", type: "text", required: true },
    { name: "storeId", label: "Store ID", type: "text", required: true },
    { name: "dueAt", label: "Due At", type: "number" },
    { name: "phase", label: "Phase", type: "text" },
    { name: "tokenDigest", label: "Token Digest", type: "text" },
    { name: "recovery", label: "Recovery Consent", type: "json" },
  ],
});

export const vendorCollection = defineCollection({
  name: "vendor",
  label: "Vendors",
  titleField: "name",
  access: { ...staffOnlyAccess },
  fields: [
    { name: "name", label: "Name", type: "text", required: true },
    { name: "email", label: "Email", type: "email", required: true },
    { name: "stripeAccountId", label: "Stripe Account ID", type: "text" },
    {
      name: "onboardingStatus",
      label: "Onboarding",
      type: "select",
      options: ["pending", "complete", "restricted"],
      defaultValue: "pending",
    },
  ],
});

export const vendorPayoutCollection = defineCollection({
  name: "vendor_payout",
  label: "Vendor Payouts",
  titleField: "stripePayoutId",
  access: { ...staffOnlyAccess },
  fields: [
    {
      name: "vendor",
      label: "Vendor",
      type: "relation",
      collection: "vendor",
      required: true,
    },
    {
      name: "stripePayoutId",
      label: "Stripe Payout ID",
      type: "text",
      required: true,
    },
    {
      name: "amountCents",
      label: "Amount (cents)",
      type: "number",
      required: true,
    },
    { name: "currency", label: "Currency", type: "text", required: true },
  ],
});

export const inventoryLedgerCollection = defineCollection({
  name: "inventory_ledger",
  label: "Inventory Ledger",
  titleField: "reason",
  access: { ...staffOnlyAccess },
  fields: [
    { name: "product", label: "Product", type: "relation", collection: "product" },
    {
      name: "variant",
      label: "Variant",
      type: "relation",
      collection: "product_variant",
    },
    { name: "order", label: "Order", type: "relation", collection: "order" },
    { name: "delta", label: "Delta", type: "number", required: true },
    { name: "reason", label: "Reason", type: "text", required: true },
  ],
});

export const downloadGrantCollection = defineCollection({
  name: "download_grant",
  label: "Download Grants",
  titleField: "fileName",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Download grants must remain unpublished.");
      }
    },
  },
  fields: [
    {
      name: "order",
      label: "Order",
      type: "relation",
      collection: "order",
      required: true,
      access: privateDownloadGrantFieldAccess,
    },
    {
      name: "productId",
      label: "Product",
      type: "text",
      required: true,
      access: privateDownloadGrantFieldAccess,
    },
    {
      name: "variantId",
      label: "Variant",
      type: "text",
      required: true,
      access: privateDownloadGrantFieldAccess,
    },
    {
      name: "assetId",
      label: "Host Asset ID",
      type: "text",
      required: true,
      access: privateDownloadGrantFieldAccess,
    },
    {
      name: "fileName",
      label: "File Name",
      type: "text",
      required: true,
      access: privateDownloadGrantFieldAccess,
    },
    {
      name: "expiresAt",
      label: "Expires At",
      type: "datetime",
      access: privateDownloadGrantFieldAccess,
    },
    {
      name: "downloadLimit",
      label: "Download Limit",
      type: "number",
      required: true,
      access: privateDownloadGrantFieldAccess,
    },
    {
      name: "downloadCount",
      label: "Authorized Downloads",
      type: "number",
      defaultValue: 0,
      access: privateDownloadGrantFieldAccess,
    },
    {
      name: "revokedAt",
      label: "Revoked At",
      type: "datetime",
      access: privateDownloadGrantFieldAccess,
    },
  ],
});

export const downloadDeliveryEventCollection = defineCollection({
  name: "download_delivery_event",
  label: "Download Delivery Events",
  titleField: "fileName",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  fields: [
    {
      name: "storeId",
      label: "Store ID",
      type: "text",
      required: true,
      access: privateDownloadGrantFieldAccess,
    },
    {
      name: "grantId",
      label: "Download Grant ID",
      type: "text",
      required: true,
      access: privateDownloadGrantFieldAccess,
    },
    {
      name: "orderId",
      label: "Order ID",
      type: "text",
      required: true,
      access: privateDownloadGrantFieldAccess,
    },
    {
      name: "productId",
      label: "Product ID",
      type: "text",
      required: true,
      access: privateDownloadGrantFieldAccess,
    },
    {
      name: "variantId",
      label: "Variant ID",
      type: "text",
      required: true,
      access: privateDownloadGrantFieldAccess,
    },
    {
      name: "fileName",
      label: "File Name",
      type: "text",
      required: true,
      access: privateDownloadGrantFieldAccess,
    },
    {
      name: "downloadNumber",
      label: "Download Number",
      type: "number",
      required: true,
      access: privateDownloadGrantFieldAccess,
    },
    {
      name: "authorizedAt",
      label: "Authorized At",
      type: "datetime",
      required: true,
      access: privateDownloadGrantFieldAccess,
    },
  ],
});

// Register each collection as its workflow ships. This alpha exposes the catalog.
export const tancommerceCollections = [
  productCategoryCollection,
  productTagCollection,
  productAttributeCollection,
  productAttributeTermCollection,
  productBrandCollection,
  productCollection,
  productVariantCollection,
  shippingClassCollection,
  taxClassCollection,
  reviewCollection,
  storeSettingsCollection,
] as const;

export const ucpCheckoutSessionCollection = defineCollection({
  name: "ucp_checkout_session",
  label: "UCP Checkout Sessions",
  titleField: "bindingHash",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("UCP checkout sessions must remain unpublished.");
      }
    },
  },
  fields: [
    { name: "bindingHash", label: "Binding hash", type: "text", required: true },
    { name: "state", label: "State", type: "text", required: true },
    { name: "expiresAt", label: "Expiry", type: "text", required: true },
    { name: "items", label: "Selected items", type: "json", required: true },
  ],
});

export const marketplacePrivateNoteCollection = defineCollection({
  name: "marketplace_private_note",
  label: "Marketplace Private Notes",
  titleField: "targetId",
  system: true,
  access: { read: [], write: [], create: [], update: [], publish: [], delete: [] },
  hooks: {
    preValidate({ doc }) {
      if (doc.published || doc.publishAt) {
        throw new Error("Marketplace private notes must remain unpublished.");
      }
    },
  },
  fields: [
    { name: "marketplaceId", label: "Marketplace", type: "text", required: true, index: true },
    { name: "targetType", label: "Target type", type: "text", required: true, index: true },
    { name: "targetId", label: "Target", type: "text", required: true, index: true },
    { name: "state", label: "State", type: "text", required: true, index: true },
    { name: "at", label: "Created", type: "number", required: true, index: true },
    { name: "note", label: "Private note", type: "json", required: true },
  ],
});
