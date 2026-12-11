import { defineCollection } from "@tanstack/cms-core/definition";
import {
  privateCommerceAccess,
  publicCatalogAccess,
  staffOnlyAccess,
  STAFF_ROLES,
} from "../access.ts";

export const catalogCurrencies = ["USD", "EUR", "GBP"] as const;

function validateQuantity(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    return "Enter a non-negative whole number.";
  }
}

export const productCollection = defineCollection({
  name: "product",
  label: "Products",
  titleField: "title",
  summaryField: "description",
  imageField: "image",
  access: { ...publicCatalogAccess },
  fields: [
    { name: "title", label: "Title", type: "text", required: true },
    { name: "slug", label: "Slug", type: "slug", from: "title" },
    { name: "description", label: "Description", type: "textarea" },
    { name: "image", label: "Product image", type: "image" },
    {
      name: "productType",
      label: "Type",
      type: "select",
      options: ["simple", "variable", "subscription", "digital", "bundle"],
      defaultValue: "simple",
    },
  ],
});

export const productVariantCollection = defineCollection({
  name: "product_variant",
  label: "Product Variants",
  titleField: "sku",
  access: { ...publicCatalogAccess },
  fields: [
    { name: "sku", label: "SKU", type: "text", required: true, unique: true },
    {
      name: "product",
      label: "Product",
      type: "relation",
      collection: "product",
      required: false,
      validate(value, { doc }) {
        if (doc.published === true && (typeof value !== "string" || value.length === 0)) {
          return "Select a product before publishing the variant.";
        }
      },
    },
    {
      name: "priceCents",
      label: "Price (cents)",
      type: "number",
      required: true,
      validate: validateQuantity,
    },
    {
      name: "currency",
      label: "Currency",
      type: "select",
      options: catalogCurrencies,
      defaultValue: "USD",
    },
    {
      name: "trackInventory",
      label: "Track inventory",
      type: "boolean",
      defaultValue: true,
    },
    {
      name: "stockStatus",
      label: "Stock status when inventory is not tracked",
      type: "select",
      options: ["in_stock", "out_of_stock"],
      defaultValue: "in_stock",
    },
    {
      name: "inventory",
      label: "Inventory",
      type: "number",
      defaultValue: 0,
      validate: validateQuantity,
    },
    {
      name: "isActive",
      label: "Active",
      type: "boolean",
      defaultValue: true,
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
    { name: "slug", label: "Slug", type: "slug", from: "name" },
  ],
});

export const couponCollection = defineCollection({
  name: "coupon",
  label: "Coupons",
  titleField: "code",
  access: { ...staffOnlyAccess },
  fields: [
    { name: "code", label: "Code", type: "text", required: true },
    {
      name: "status",
      label: "Status",
      type: "select",
      options: ["active", "disabled", "expired"],
      defaultValue: "active",
    },
    {
      name: "discountType",
      label: "Discount Type",
      type: "select",
      options: ["percent", "fixed", "free_shipping"],
      required: true,
    },
    { name: "amount", label: "Amount", type: "number", required: true },
    { name: "currency", label: "Currency", type: "text" },
  ],
});

export const shippingZoneCollection = defineCollection({
  name: "shipping_zone",
  label: "Shipping Zones",
  titleField: "name",
  access: { ...staffOnlyAccess },
  fields: [
    { name: "name", label: "Name", type: "text", required: true },
    { name: "order", label: "Order", type: "number", defaultValue: 0 },
  ],
});

export const shippingMethodCollection = defineCollection({
  name: "shipping_method",
  label: "Shipping Methods",
  titleField: "name",
  access: { ...staffOnlyAccess },
  fields: [
    { name: "name", label: "Name", type: "text", required: true },
    {
      name: "zone",
      label: "Zone",
      type: "relation",
      collection: "shipping_zone",
      required: true,
    },
    {
      name: "type",
      label: "Type",
      type: "select",
      options: ["flat", "free", "pickup", "weight"],
      required: true,
    },
    {
      name: "enabled",
      label: "Enabled",
      type: "boolean",
      defaultValue: true,
    },
  ],
});

export const taxRateCollection = defineCollection({
  name: "tax_rate",
  label: "Tax Rates",
  titleField: "name",
  access: { ...staffOnlyAccess },
  fields: [
    { name: "name", label: "Name", type: "text", required: true },
    { name: "country", label: "Country", type: "text", required: true },
    { name: "region", label: "Region", type: "text" },
    {
      name: "rateBps",
      label: "Rate (basis points)",
      type: "number",
      required: true,
    },
    { name: "priority", label: "Priority", type: "number", defaultValue: 0 },
  ],
});

export const storeSettingsCollection = defineCollection({
  name: "store_settings",
  label: "Store Settings",
  titleField: "key",
  access: { ...staffOnlyAccess },
  fields: [
    { name: "key", label: "Key", type: "text", required: true },
    {
      name: "valueJson",
      label: "Value JSON",
      type: "textarea",
      required: true,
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
    { name: "cartKey", label: "Cart Key", type: "text", required: true, index: true },
    { name: "expiresAt", label: "Reservation Expiry", type: "number", required: true },
    { name: "variantIds", label: "Reserved Variants", type: "json", required: true },
    { name: "quote", label: "Confirmed Quote", type: "json", required: true },
    { name: "stripeAccountId", label: "Stripe Account", type: "text" },
    { name: "stripeIdempotencyKey", label: "Stripe Idempotency Key", type: "text" },
    { name: "stripeSessionId", label: "Stripe Session", type: "text" },
    { name: "stripeSessionOptions", label: "Stripe Session Options", type: "json" },
    { name: "releaseReason", label: "Release Reason", type: "text" },
    { name: "shopperKind", label: "Shopper Kind", type: "text" },
    {
      name: "paymentStatus",
      label: "Payment Status",
      type: "select",
      options: ["pending", "paid", "failed", "expired"],
      defaultValue: "pending",
    },
    {
      name: "reservationState",
      label: "Reservation State",
      type: "select",
      options: ["held", "released", "consumed"],
      defaultValue: "held",
    },
    { name: "completedEffects", label: "Completed Settlement Effects", type: "json" },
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
      options: ["awaiting_session", "pending", "processed", "ignored"],
      required: true,
    },
  ],
});

export const orderCollection = defineCollection({
  name: "order",
  label: "Orders",
  titleField: "orderNumber",
  access: { read: STAFF_ROLES, write: [], create: [], update: [], publish: [], delete: [] },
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
      name: "checkoutAttemptId",
      label: "Checkout Attempt",
      type: "text",
      required: true,
      unique: true,
    },
    { name: "amount", label: "Total (minor units)", type: "number", required: true },
    { name: "currency", label: "Currency", type: "text", required: true },
    {
      name: "stripePaymentIntentId",
      label: "Stripe Payment Intent",
      type: "text",
      required: true,
      unique: true,
    },
    { name: "items", label: "Confirmed Items", type: "json", required: true },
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
      options: ["pending", "paid", "fulfilled", "cancelled", "refunded", "partially_refunded"],
      defaultValue: "pending",
    },
    {
      name: "paymentStatus",
      label: "Payment Status",
      type: "select",
      options: ["unpaid", "authorized", "paid", "failed", "refunded", "partially_refunded"],
      defaultValue: "unpaid",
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
  fields: [
    { name: "email", label: "Email", type: "email", required: true },
    { name: "name", label: "Name", type: "text" },
    { name: "stripeCustomerId", label: "Stripe Customer ID", type: "text" },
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
  access: { ...privateCommerceAccess },
  fields: [
    {
      name: "product",
      label: "Product",
      type: "relation",
      collection: "product",
      required: true,
    },
    { name: "title", label: "Title", type: "text" },
    { name: "body", label: "Body", type: "textarea", required: true },
    { name: "rating", label: "Rating", type: "number", required: true },
    {
      name: "status",
      label: "Status",
      type: "select",
      options: ["pending", "approved", "rejected"],
      defaultValue: "pending",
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
  access: { ...staffOnlyAccess },
  fields: [
    { name: "cartId", label: "Cart ID", type: "text", required: true },
    { name: "sentAt", label: "Sent At", type: "datetime" },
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
  titleField: "token",
  access: { ...privateCommerceAccess },
  fields: [
    {
      name: "order",
      label: "Order",
      type: "relation",
      collection: "order",
      required: true,
    },
    { name: "token", label: "Token", type: "text", required: true },
    {
      name: "expiresAt",
      label: "Expires At",
      type: "datetime",
      required: true,
    },
    {
      name: "downloadCount",
      label: "Downloads",
      type: "number",
      defaultValue: 0,
    },
  ],
});

// Register each collection as its workflow ships. This alpha exposes the catalog.
export const tancommerceCollections = [productCollection, productVariantCollection] as const;
