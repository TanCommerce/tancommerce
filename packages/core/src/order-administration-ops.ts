import {
  recordAuthorizedOrderFulfillment,
  recordOrderFulfillmentInput,
  voidAuthorizedOrderFulfillment,
  voidOrderFulfillmentInput,
} from "./order-fulfillment.ts";
import { createHash } from "node:crypto";
import { CmsError, defineEventHandler, defineOp } from "@tanstack/cms-core";
import type { EventHandlerDefinition } from "@tanstack/cms-core";
import { getAs, getStorage, listAs } from "@tanstack/cms-core/server";
import { accessContext, commitDocument, systemContext } from "@tanstack/cms-core/server";
import type { CmsOpContext, CmsSession } from "@tanstack/cms-core";
import { z } from "zod";
import type { OrderAdministrationConfig, OrderStatus } from "./types.ts";
import { STAFF_ROLES } from "./access.ts";
import { serializeOrderLinesCsv, serializeOrderSummariesCsv } from "./order-summary-csv.ts";
import { bulkOrderFulfillmentInput, runBulkOrderFulfillment } from "./bulk-order-fulfillment.ts";
import {
  bulkDownloadRegenerationInput,
  runBulkDownloadRegeneration,
} from "./bulk-download-regeneration.ts";

import {
  markAuthorizedStoreOrderFulfilled,
  orderReferenceInput,
  updateAuthorizedOrderReference,
  readAuthorizedStoreOrder,
  readAuthorizedStoreOrderCustomerReport,
  readAuthorizedStoreOrderForReport,
  readAuthorizedStoreOrderMigrationEvidence,
  readAuthorizedStoreOrderForRevenue,
  readAuthorizedStoreOrderProductSalesForReport,
  readAuthorizedStoreOrderRefundActivity,
  readAuthorizedStoreOrderTaxForReport,
  storeOrderSummary,
  staffOrderPaymentStatusSchema,
  staffOrderSalesChannelSchema,
} from "./order-administration.ts";
import { buildOrderTaxReport } from "./tax-report.ts";
import { buildOrderProfitReport } from "./order-profit-report.ts";
import { buildRevenueReport } from "./revenue-report.ts";
import type { RevenueReportOrder } from "./revenue-report.ts";
import type { OrderTaxReportFact } from "./tax-report.ts";
import { buildCouponSalesReport } from "./coupon-sales-report.ts";
import { buildCustomerOrdersReport } from "./customer-orders-report.ts";
import { buildCustomerAnalyticsReport } from "./customer-analytics-report.ts";
import { createRefundActivityReportAccumulator } from "./refund-report.ts";
import { buildDownloadReport, buildDownloadReportCsvExport } from "./download-report.ts";
import {
  buildFilteredProductSalesDailyTotals,
  buildFilteredProductSalesDailyTotalsByProduct,
  buildFilteredProductSalesDailyTotalsByVariant,
  buildFilteredProductSalesHourlyTotals,
  buildFilteredProductSalesHourlyTotalsByProduct,
  buildFilteredProductSalesHourlyTotalsByVariant,
  buildProductSalesDailyTotals,
  buildProductSalesHourlyTotals,
  buildProductSalesReport,
} from "./product-sales-report.ts";
import { buildProductSalesCsvExport } from "./product-sales-csv.ts";
import { buildCategorySalesCsvExport } from "./category-sales-csv.ts";
import { buildShippingRevenueReport } from "./shipping-revenue-report.ts";
import type { ShippingRevenueReportOrder } from "./shipping-revenue-report.ts";
import { currencyMinorUnitDigits } from "./currency-minor-units.ts";
import { loadStoreTimeZone } from "./store-time-zone.ts";
import { loadStoreWeekStartsOn } from "./store-calendar.ts";
import { storeCalendarDateRange } from "./sale-pricing.ts";
import {
  productSalesDatePresetSchema,
  resolveProductSalesDatePreset,
} from "./store-date-presets.ts";
import {
  productCategoryCollection,
  productCollection,
  productVariantCollection,
  downloadDeliveryEventCollection,
  orderCollection,
  productSalesReportCsvExportJobCollection,
} from "./collections/index.ts";
import {
  addAuthorizedStoreCustomerOrderNote,
  addAuthorizedStoreOrderNote,
  listAuthorizedStoreCustomerOrderNotes,
  listAuthorizedStoreOrderNotes,
} from "./order-notes.ts";
import { orderRefundLedgerSchema } from "./order-refund-ops.ts";
import { queueAuthorizedOrderDetailsEmail } from "./order-details-email.ts";
import { bulkOrderDetailsInput, runBulkOrderDetails } from "./bulk-order-details-email.ts";
import { getMailAdapter, noopMailAdapter, sendMail } from "./mail.ts";
import {
  listAuthorizedAdminDownloadGrants,
  regenerateAuthorizedAdminDownloadPermissions,
  setAuthorizedAdminDownloadAccess,
} from "./download-entitlements.ts";

type AnalyticsOrderDiscoveryInput = Omit<
  Parameters<OrderAdministrationConfig["listAuthorizedOrders"]>[0],
  "purpose"
>;

function listAuthorizedAnalyticsOrders(
  config: OrderAdministrationConfig,
  input: AnalyticsOrderDiscoveryInput,
) {
  return config.listAuthorizedOrders({ ...input, purpose: "analytics-report" });
}

const idSchema = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const statusSchema: z.ZodType<OrderStatus> = z.enum([
  "pending",
  "on-hold",
  "processing",
  "paid",
  "fulfilled",
  "cancelled",
  "refunded",
  "partially_refunded",
]);
const listInputObjectSchema = z.strictObject({
  status: statusSchema.optional(),
  sort: z.literal("recent").optional(),
  paymentStatus: staffOrderPaymentStatusSchema.optional(),
  salesChannel: staffOrderSalesChannelSchema.optional(),
  placedFrom: z.iso.date().optional(),
  placedThrough: z.iso.date().optional(),
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/)
    .optional(),
  minTotal: z
    .string()
    .max(24)
    .regex(/^\d+(?:\.\d+)?$/)
    .optional(),
  maxTotal: z
    .string()
    .max(24)
    .regex(/^\d+(?:\.\d+)?$/)
    .optional(),
  search: z.string().trim().min(1).max(100).optional(),
  cursor: z.string().min(1).max(1024).optional(),
  limit: z.int().min(1).max(50).optional(),
});
const listInputSchema = listInputObjectSchema.refine(({ sort, cursor }) => !sort || !cursor, {
  message: "Recent order previews do not accept a cursor.",
});
const readInputSchema = z.strictObject({ orderId: idSchema });
const noteListInputSchema = z.strictObject({
  orderId: idSchema,
  cursor: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z#[a-f0-9]{64}$/)
    .optional(),
  limit: z.int().min(1).max(100).optional(),
});
const noteAddInputSchema = z.strictObject({
  orderId: idSchema,
  requestId: z.uuid(),
  note: z.string().trim().min(1).max(5000),
});
const orderReportInputSchema = z
  .strictObject({ startDate: z.iso.date(), endDate: z.iso.date() })
  .refine(({ startDate, endDate }) => startDate <= endDate, {
    message: "The report start date must be on or before its end date.",
    path: ["endDate"],
  });
const revenueReportInputSchema = z
  .strictObject({
    startDate: z.iso.date(),
    endDate: z.iso.date(),
    interval: z.enum(["day", "week", "month", "quarter", "year"]).default("week"),
    dateType: z.enum(["created", "paid", "completed"]).default("paid"),
    segmentBy: z.enum(["coupon", "product"]).optional(),
  })
  .refine(({ startDate, endDate }) => startDate <= endDate, {
    message: "The report start date must be on or before its end date.",
    path: ["endDate"],
  });
const customerAnalyticsReportInputSchema = z
  .strictObject({
    startDate: z.iso.date(),
    endDate: z.iso.date(),
    search: z.string().trim().max(254).optional(),
    sortBy: z.enum(["email", "orderCount", "totalSpend", "firstOrderAt", "lastOrderAt"]).optional(),
    direction: z.enum(["asc", "desc"]).optional(),
    limit: z.int().min(1).max(100).optional(),
    cursor: z
      .string()
      .regex(/^\d{1,16}$/)
      .optional(),
  })
  .refine(({ startDate, endDate }) => startDate <= endDate, {
    message: "The report start date must be on or before its end date.",
    path: ["endDate"],
  });
const downloadReportInputSchema = z
  .strictObject({
    startDate: z.iso.date(),
    endDate: z.iso.date(),
    orderId: idSchema.optional(),
    orderNumber: z.string().trim().min(1).max(256).optional(),
    customerEmailSearch: z.string().trim().min(1).max(254).optional(),
    productSearch: z.string().trim().min(1).max(100).optional(),
    filterMatch: z.enum(["all", "any"]).optional(),
    sortBy: z.enum(["date", "productTitle"]).optional(),
    direction: z.enum(["asc", "desc"]).optional(),
    cursor: z
      .string()
      .regex(/^(0|[1-9]\d{0,14})$/)
      .optional(),
    limit: z.int().min(1).max(100).optional(),
  })
  .refine(({ startDate, endDate }) => startDate <= endDate, {
    message: "The download report start date must be on or before its end date.",
    path: ["endDate"],
  });
const downloadReportCsvInputSchema = z
  .strictObject({
    startDate: z.iso.date(),
    endDate: z.iso.date(),
    orderId: idSchema.optional(),
    orderNumber: z.string().trim().min(1).max(256).optional(),
    customerEmailSearch: z.string().trim().min(1).max(254).optional(),
    productSearch: z.string().trim().min(1).max(100).optional(),
    filterMatch: z.enum(["all", "any"]).optional(),
    sortBy: z.enum(["date", "productTitle"]).optional(),
    direction: z.enum(["asc", "desc"]).optional(),
  })
  .refine(({ startDate, endDate }) => startDate <= endDate, {
    message: "The download report start date must be on or before its end date.",
    path: ["endDate"],
  });
const downloadReportEventDataSchema = z.object({
  storeId: idSchema,
  orderId: idSchema,
  productId: idSchema,
  variantId: idSchema,
  fileName: z.string().min(1).max(180),
  downloadNumber: z.int().min(1).max(100_000),
  authorizedAt: z.iso.datetime(),
});
const productSalesReportInputSchema = z
  .strictObject({
    startDate: z.iso.date().optional(),
    endDate: z.iso.date().optional(),
    datePreset: productSalesDatePresetSchema.optional(),
    productId: idSchema.optional(),
    search: z.string().trim().min(1).max(100).optional(),
    groupBy: z.enum(["variant", "product"]).optional(),
    categoryIds: z.array(idSchema).min(1).optional(),
    categoryMatch: z.enum(["all", "any"]).optional(),
    comparisonProductIds: z.array(idSchema).min(1).max(20).optional(),
    cursor: z
      .string()
      .regex(/^(0|[1-9]\d{0,14})$/)
      .optional(),
    limit: z.int().min(1).max(100).optional(),
    sortBy: z
      .enum(["product", "sku", "itemsSold", "netSales", "orders", "variationsSold"])
      .optional(),
    direction: z.enum(["asc", "desc"]).optional(),
  })
  .refine(({ groupBy, sortBy }) => !(groupBy !== "product" && sortBy === "variationsSold"), {
    message: "The selected product report sort field is not available for this row type.",
    path: ["sortBy"],
  })
  .refine(({ groupBy, comparisonProductIds }) => !comparisonProductIds || groupBy === "product", {
    message: "Product comparisons are available only for product totals.",
    path: ["comparisonProductIds"],
  })
  .refine(
    ({ comparisonProductIds }) =>
      !comparisonProductIds || new Set(comparisonProductIds).size === comparisonProductIds.length,
    {
      message: "Product comparison IDs must be unique.",
      path: ["comparisonProductIds"],
    },
  )
  .refine(({ categoryIds }) => !categoryIds || new Set(categoryIds).size === categoryIds.length, {
    message: "Product category filter IDs must be unique.",
    path: ["categoryIds"],
  })
  .refine(
    ({ datePreset, startDate, endDate }) => Boolean(datePreset) || Boolean(startDate && endDate),
    {
      message: "Choose a product sales date preset or provide both custom dates.",
      path: ["endDate"],
    },
  )
  .refine(
    ({ datePreset, startDate, endDate }) =>
      Boolean(datePreset) || !startDate || !endDate || startDate <= endDate,
    {
      message: "The product sales report start date must be on or before its end date.",
      path: ["endDate"],
    },
  );
const productSalesCsvInputSchema = z
  .strictObject({
    startDate: z.iso.date(),
    endDate: z.iso.date(),
    productId: idSchema.optional(),
    search: z.string().trim().min(1).max(100).optional(),
    groupBy: z.enum(["variant", "product"]).optional(),
    categoryIds: z.array(idSchema).min(1).optional(),
    categoryMatch: z.enum(["all", "any"]).optional(),
    sortBy: z
      .enum(["product", "sku", "itemsSold", "netSales", "orders", "variationsSold"])
      .optional(),
    direction: z.enum(["asc", "desc"]).optional(),
  })
  .refine(({ startDate, endDate }) => startDate <= endDate, {
    message: "The product sales report start date must be on or before its end date.",
    path: ["endDate"],
  })
  .refine(({ categoryIds }) => !categoryIds || new Set(categoryIds).size === categoryIds.length, {
    message: "Product category filter IDs must be unique.",
    path: ["categoryIds"],
  })
  .refine(({ groupBy, sortBy }) => !(groupBy !== "product" && sortBy === "variationsSold"), {
    message: "The selected product sales CSV sort field is not available for this row type.",
    path: ["sortBy"],
  });
const productSalesCsvExportRequestSchema = productSalesCsvInputSchema.extend({
  requestId: z.uuid(),
});
const downloadReportCsvExportRequestSchema = downloadReportCsvInputSchema.extend({
  requestId: z.uuid(),
});
const categorySalesReportInputSchema = z
  .strictObject({
    startDate: z.iso.date(),
    endDate: z.iso.date(),
    search: z.string().trim().min(1).max(100).optional(),
    categoryId: idSchema.optional(),
    comparisonCategoryIds: z.array(idSchema).min(1).max(20).optional(),
    cursor: z
      .string()
      .regex(/^(0|[1-9]\d{0,14})$/)
      .optional(),
    limit: z.int().min(1).max(100).optional(),
    sortBy: z.enum(["category", "products", "itemsSold", "netSales", "orders"]).optional(),
    direction: z.enum(["asc", "desc"]).optional(),
  })
  .refine(({ startDate, endDate }) => startDate <= endDate, {
    message: "The category sales report start date must be on or before its end date.",
    path: ["endDate"],
  })
  .refine(
    ({ comparisonCategoryIds }) =>
      !comparisonCategoryIds ||
      new Set(comparisonCategoryIds).size === comparisonCategoryIds.length,
    {
      message: "Category comparison IDs must be unique.",
      path: ["comparisonCategoryIds"],
    },
  );
const categorySalesComparisonPickerInputSchema = z
  .strictObject({
    search: z.string().trim().min(1).max(100).optional(),
    cursor: z.string().min(1).max(1024).optional(),
    selectedCategoryIds: z.array(idSchema).max(20).optional(),
  })
  .refine(
    ({ selectedCategoryIds }) =>
      !selectedCategoryIds || new Set(selectedCategoryIds).size === selectedCategoryIds.length,
    {
      message: "Selected category IDs must be unique.",
      path: ["selectedCategoryIds"],
    },
  );
const productSalesComparisonPickerInputSchema = z
  .strictObject({
    search: z.string().trim().min(1).max(100).optional(),
    cursor: z.string().min(1).max(1024).optional(),
    selectedProductIds: z.array(idSchema).max(20).optional(),
  })
  .refine(
    ({ selectedProductIds }) =>
      !selectedProductIds || new Set(selectedProductIds).size === selectedProductIds.length,
    {
      message: "Selected product IDs must be unique.",
      path: ["selectedProductIds"],
    },
  );
const categorySalesCsvInputSchema = z
  .strictObject({
    startDate: z.iso.date(),
    endDate: z.iso.date(),
    search: z.string().trim().min(1).max(100).optional(),
    categoryId: idSchema.optional(),
    sortBy: z.enum(["category", "products", "itemsSold", "netSales", "orders"]).optional(),
    direction: z.enum(["asc", "desc"]).optional(),
  })
  .refine(({ startDate, endDate }) => startDate <= endDate, {
    message: "The category sales report start date must be on or before its end date.",
    path: ["endDate"],
  });
const categorySalesCsvExportRequestSchema = categorySalesCsvInputSchema.extend({
  requestId: z.uuid(),
});
const orderCsvInputSchema = z.strictObject({
  filters: listInputObjectSchema.omit({ cursor: true, limit: true, sort: true }),
  kind: z.enum(["summaries", "lines"]),
});
const orderCsvRequestSchema = orderCsvInputSchema.extend({ requestId: z.uuid() });
const productSalesCsvExportJobSchema = z
  .object({
    storeId: idSchema,
    requesterId: idSchema,
    requestKey: z.string().regex(/^[0-9a-f]{64}$/),
    reportKind: z.enum(["product", "category", "downloads", "orders"]).default("product"),
    requestData: z.union([
      productSalesCsvInputSchema,
      categorySalesCsvInputSchema,
      downloadReportCsvInputSchema,
      orderCsvInputSchema,
    ]),
    orderIds: z.object({ ids: z.array(idSchema).max(5000).optional() }).default({}),
    reportUrl: z.url(),
    status: z.enum(["queued", "processing", "ready", "failed", "expired"]),
    attempts: z.int().nonnegative(),
    nextAttemptAt: z.int().nonnegative().optional(),
    leaseUntil: z.int().nonnegative().optional(),
    csv: z.string().optional(),
    fileName: z.string().optional(),
    rowCount: z.int().nonnegative().optional(),
    complete: z.boolean().optional(),
    createdAt: z.int().nonnegative(),
    completedAt: z.int().nonnegative().optional(),
    expiresAt: z.int().nonnegative().optional(),
    mailStatus: z.enum(["pending", "sending", "sent", "failed"]),
    mailAttempts: z.int().nonnegative(),
    mailNextAttemptAt: z.int().nonnegative().optional(),
    mailLeaseUntil: z.int().nonnegative().optional(),
    failureCode: z.enum(["none", "row_limit", "authorization_revoked", "processing", "email"]),
    published: z.literal(false),
  })
  .passthrough()
  .superRefine((job, context) => {
    const matchesKind =
      job.reportKind === "product"
        ? productSalesCsvInputSchema.safeParse(job.requestData).success
        : job.reportKind === "category"
          ? categorySalesCsvInputSchema.safeParse(job.requestData).success
          : job.reportKind === "downloads"
            ? downloadReportCsvInputSchema.safeParse(job.requestData).success
            : orderCsvInputSchema.safeParse(job.requestData).success;
    if (!matchesKind) {
      context.addIssue({
        code: "custom",
        message: "The background CSV report kind does not match its filters.",
        path: ["requestData"],
      });
    }
  });
const productSalesCsvExportJobIdSchema = z.strictObject({ jobId: idSchema });
const productSalesCsvExportTtlMs = 7 * 24 * 60 * 60_000;
const productSalesCsvExportMaxAttempts = 10;
const productSalesCsvExportLeaseMs = 60_000;
const productSalesCsvExportContext = systemContext("manage private staff report CSV export jobs", {
  actor: "scheduler",
});
const couponSalesReportInputSchema = z
  .strictObject({
    startDate: z.iso.date(),
    endDate: z.iso.date(),
    search: z.string().trim().min(1).max(100).optional(),
    couponCode: z.string().trim().min(1).max(64).optional(),
    couponCodes: z.array(z.string().trim().min(1).max(64)).min(1).max(100).optional(),
    cursor: z
      .string()
      .regex(/^(0|[1-9]\d{0,14})$/)
      .optional(),
    limit: z.int().min(1).max(100).optional(),
    sortBy: z.enum(["couponCode", "orders", "amountDiscounted"]).optional(),
    direction: z.enum(["asc", "desc"]).optional(),
  })
  .refine(({ startDate, endDate }) => startDate <= endDate, {
    message: "The coupon sales report start date must be on or before its end date.",
    path: ["endDate"],
  })
  .superRefine(({ couponCode, couponCodes }, context) => {
    const selectedCodes = [...(couponCode ? [couponCode] : []), ...(couponCodes ?? [])];
    if (selectedCodes.length > 100) {
      context.addIssue({
        code: "custom",
        message: "Coupon comparison supports at most 100 codes.",
        path: ["couponCodes"],
      });
    }
    if (
      new Set(selectedCodes.map((code) => code.toLocaleUpperCase("en-US"))).size !==
      selectedCodes.length
    ) {
      context.addIssue({
        code: "custom",
        message: "Coupon comparison codes must be unique.",
        path: ["couponCodes"],
      });
    }
  });

const productSalesStockStatusSchema = z.enum(["in_stock", "out_of_stock", "on_backorder"]);
const productSalesBackordersSchema = z.enum(["inherit", "no", "notify", "allow"]);
const productSalesVariantInventorySchema = z.object({
  trackInventory: z.boolean(),
  inventory: z.int().nonnegative().safe(),
  backorders: productSalesBackordersSchema.default("inherit"),
  stockStatus: productSalesStockStatusSchema.default("in_stock"),
});

function productSalesCurrentStock(
  inventory: z.infer<typeof productSalesVariantInventorySchema> | null,
  productBackorders: "no" | "notify" | "allow" | undefined,
) {
  if (!inventory) {
    return {
      stockState: "unavailable" as const,
      stockQuantity: null,
      stockStatus: null,
    };
  }
  if (!inventory.trackInventory) {
    return {
      stockState: "untracked" as const,
      stockQuantity: null,
      stockStatus: inventory.stockStatus,
    };
  }
  const effectiveBackorders =
    inventory.backorders === "inherit" ? productBackorders : inventory.backorders;
  const stockStatus =
    inventory.inventory > 0
      ? "in_stock"
      : effectiveBackorders === undefined
        ? null
        : effectiveBackorders === "no"
          ? "out_of_stock"
          : "on_backorder";
  return {
    stockState: stockStatus ? ("tracked" as const) : ("unavailable" as const),
    stockQuantity: inventory.inventory,
    stockStatus,
  };
}

function productSalesCurrentStockForVariants(
  inventories: ReadonlyArray<z.infer<typeof productSalesVariantInventorySchema> | null>,
  productBackorders: "no" | "notify" | "allow" | undefined,
) {
  if (inventories.length === 0 || inventories.some((inventory) => inventory === null)) {
    return {
      stockState: "unavailable" as const,
      stockQuantity: null,
      stockStatus: null,
    };
  }

  const stock = inventories.map((inventory) =>
    productSalesCurrentStock(inventory, productBackorders),
  );
  const trackedCount = stock.filter(({ stockState }) => stockState === "tracked").length;
  const untrackedCount = stock.filter(({ stockState }) => stockState === "untracked").length;
  const stockState =
    trackedCount === stock.length
      ? ("tracked" as const)
      : untrackedCount === stock.length
        ? ("untracked" as const)
        : ("mixed" as const);
  const stockQuantity =
    stockState === "tracked"
      ? stock.reduce((sum, item) => sum + (item.stockQuantity ?? 0), 0)
      : null;
  if (stockQuantity !== null && !Number.isSafeInteger(stockQuantity)) {
    return {
      stockState: "unavailable" as const,
      stockQuantity: null,
      stockStatus: null,
    };
  }

  const statuses = stock.map(({ stockStatus }) => stockStatus);
  const stockStatus = statuses.includes("in_stock")
    ? ("in_stock" as const)
    : statuses.includes("on_backorder")
      ? ("on_backorder" as const)
      : statuses.every((status) => status === "out_of_stock")
        ? ("out_of_stock" as const)
        : null;
  return { stockState, stockQuantity, stockStatus };
}

async function loadProductSalesCurrentStockByProduct(
  storage: Awaited<ReturnType<typeof getStorage>>,
  productIds: ReadonlyArray<string>,
) {
  const byProduct = new Map<
    string,
    Array<z.infer<typeof productSalesVariantInventorySchema> | null>
  >();
  const seenVariantIds = new Set<string>();
  const variantSchema = z.object({
    product: idSchema,
    isActive: z.boolean().default(true),
  });

  for (let productOffset = 0; productOffset < productIds.length; productOffset += 100) {
    const productBatch = productIds.slice(productOffset, productOffset + 100);
    let offset = 0;
    let total = 0;
    while (true) {
      const page = await storage.queryDocuments({
        collections: [productVariantCollection.name],
        publishedOnly: false,
        where: [{ field: "product", op: "in", value: productBatch }],
        sort: { field: "id", dir: "asc" },
        limit: 100,
        offset,
      });
      if (offset === 0) {
        total = page.total;
      } else if (page.total !== total) {
        throw new Error("Product variant inventory changed while it was being read.");
      }
      if (page.items.length === 0 && offset < total) {
        throw new Error("Product variant inventory could not be read completely.");
      }
      for (const row of page.items) {
        if (seenVariantIds.has(row.id)) {
          throw new Error("Product variant inventory returned a duplicate row.");
        }
        seenVariantIds.add(row.id);
        const parsed = variantSchema.safeParse(row.doc);
        if (!parsed.success) {
          throw new Error("Product variant inventory is malformed.");
        }
        if (!parsed.data.isActive) {
          continue;
        }
        const inventory = productSalesVariantInventorySchema.safeParse(row.doc);
        const values = byProduct.get(parsed.data.product) ?? [];
        values.push(inventory.success ? inventory.data : null);
        byProduct.set(parsed.data.product, values);
      }
      offset += page.items.length;
      if (offset >= total) {
        break;
      }
    }
  }
  return byProduct;
}

async function runProductSalesReport(
  config: OrderAdministrationConfig,
  input: unknown,
  context: CmsOpContext,
  kind: "product" | "category",
  includeAllItems = false,
) {
  const staff = requireStaffOrderAccess(context);
  const data =
    kind === "product"
      ? productSalesReportInputSchema.parse(input)
      : categorySalesReportInputSchema.parse(input);
  const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
  assertCollectionAccess(staff.session, productCollection.name, "read");
  assertCollectionAccess(staff.session, productVariantCollection.name, "read");
  if (
    kind === "category" ||
    !includeAllItems ||
    (kind === "product" && "categoryIds" in data && data.categoryIds !== undefined)
  ) {
    assertCollectionAccess(staff.session, productCategoryCollection.name, "read");
  }
  const timeZone = await loadStoreTimeZone();
  const datePreset = "datePreset" in data ? data.datePreset : undefined;
  const needsWeekStart =
    kind === "category" ||
    (kind === "product" && !includeAllItems) ||
    datePreset === "week_to_date" ||
    datePreset === "last_week";
  const weekStartsOn = needsWeekStart ? await loadStoreWeekStartsOn() : undefined;
  const reportDates = datePreset
    ? resolveProductSalesDatePreset({
        preset: datePreset,
        timeZone,
        ...(weekStartsOn !== undefined ? { weekStartsOn } : null),
      })
    : data.startDate && data.endDate
      ? { startDate: data.startDate, endDate: data.endDate }
      : null;
  if (!reportDates) {
    throw new CmsError("The product sales report date range is invalid.", "BAD_REQUEST");
  }
  const { startDate, endDate } = reportDates;
  const range = storeCalendarDateRange({
    startDate,
    endDate,
    timeZone,
  });
  if (!range) {
    throw new CmsError("The product sales report date range is invalid.", "BAD_REQUEST");
  }

  let cursor: string | undefined;
  const seenCursors = new Set<string>();
  const seenOrderIds = new Set<string>();
  const orders: Array<{
    orderId: string;
    placedAt: string;
    status: string;
    paymentStatus: string;
    currency: string;
    refundedAmount: number;
    marketplaceRefundedAmount?: unknown;
    items: ReadonlyArray<unknown>;
    pricingSnapshot: unknown;
    refundLedger: unknown;
  }> = [];

  while (true) {
    let page: { orderIds: Array<string>; nextCursor: string | null };
    try {
      page = z
        .strictObject({
          orderIds: z.array(idSchema).max(50),
          nextCursor: z.string().min(1).max(1024).nullable(),
        })
        .parse(
          await listAuthorizedAnalyticsOrders(config, {
            ...staff,
            cursor,
            limit: 50,
            placedAtBefore: range.endExclusive,
          }),
        );
    } catch {
      throw new CmsError("Authorized product report discovery is unavailable.", "INTERNAL");
    }
    if (
      new Set(page.orderIds).size !== page.orderIds.length ||
      (page.nextCursor !== null &&
        (page.orderIds.length === 0 ||
          page.nextCursor === cursor ||
          seenCursors.has(page.nextCursor)))
    ) {
      throw new CmsError("Authorized product report discovery is unavailable.", "INTERNAL");
    }

    for (const orderId of page.orderIds) {
      if (seenOrderIds.has(orderId)) {
        throw new CmsError("Authorized product report discovery is unavailable.", "INTERNAL");
      }
      seenOrderIds.add(orderId);
      let result: Awaited<ReturnType<typeof readAuthorizedStoreOrderProductSalesForReport>>;
      try {
        result = await readAuthorizedStoreOrderProductSalesForReport({
          orderId,
          authorize: ({ transaction, orderId: authorizedOrderId }) =>
            config.authorize({ ...staff, transaction, orderId: authorizedOrderId }),
        });
      } catch (error) {
        if (error instanceof CmsError && error.code === "NOT_FOUND") {
          continue;
        }
        throw error;
      }
      const placedAt = Date.parse(result.placedAt);
      if (!Number.isFinite(placedAt) || placedAt >= Date.parse(range.endExclusive)) {
        throw new CmsError("Authorized product report discovery is unavailable.", "INTERNAL");
      }
      orders.push({
        ...result.summary,
        placedAt: result.placedAt,
        items: result.items,
        pricingSnapshot: result.pricingSnapshot,
        refundLedger: result.refundLedger,
        ...(result.marketplaceRefundedAmount === undefined
          ? null
          : { marketplaceRefundedAmount: result.marketplaceRefundedAmount }),
      });
    }

    if (page.nextCursor === null) {
      break;
    }
    seenCursors.add(page.nextCursor);
    cursor = page.nextCursor;
  }

  const baseReport = buildProductSalesReport({
    orders,
    startDate,
    endDate,
    timeZone,
  });
  const storage = await getStorage();
  const productSalesVariantSchema = z.object({
    product: idSchema.optional(),
    sku: z.string().trim().min(1).max(256).optional(),
  });
  const variantById = new Map<
    string,
    {
      productId?: string;
      sku: string | null;
      inventory: z.infer<typeof productSalesVariantInventorySchema> | null;
    }
  >();
  const variantIds = [...new Set(baseReport.items.map(({ variantId }) => variantId))];
  try {
    for (let offset = 0; offset < variantIds.length; offset += 100) {
      const batch = variantIds.slice(offset, offset + 100);
      const rows = await storage.getDocuments(productVariantCollection.name, batch);
      for (const row of rows) {
        const parsed = productSalesVariantSchema.safeParse(row.doc);
        const inventory = productSalesVariantInventorySchema.safeParse(row.doc);
        variantById.set(row.id, {
          ...(parsed?.success && parsed.data.product ? { productId: parsed.data.product } : null),
          sku: parsed?.success ? (parsed.data.sku ?? null) : null,
          inventory: inventory.success ? inventory.data : null,
        });
      }
    }
  } catch {
    throw new CmsError("Product report catalog lookup is unavailable.", "INTERNAL");
  }
  if (kind === "category" && variantById.size !== variantIds.length) {
    throw new CmsError("Product category report catalog lookup is unavailable.", "INTERNAL");
  }
  const productIds = [
    ...new Set(
      [...variantById.values()].flatMap(({ productId }) =>
        productId === undefined ? [] : [productId],
      ),
    ),
  ];
  if (kind === "category" && [...variantById.values()].some(({ productId }) => !productId)) {
    throw new CmsError("Product category report catalog lookup is unavailable.", "INTERNAL");
  }
  const productDetails = new Map<
    string,
    {
      title: string;
      productType?:
        | "simple"
        | "variable"
        | "subscription"
        | "digital"
        | "bundle"
        | "external"
        | "grouped";
      sku?: string;
      categoryIds: Array<string>;
      backorders: "no" | "notify" | "allow" | undefined;
    }
  >();
  const includeProductCategories =
    kind === "category" ||
    !includeAllItems ||
    (kind === "product" && "categoryIds" in data && Boolean(data.categoryIds?.length));
  const productSalesProductTitleSchema = z.object({
    title: z.string().trim().min(1).max(500),
    sku: z
      .string()
      .max(200)
      .transform((sku) => sku.trim())
      .optional(),
    productType: z
      .enum(["simple", "variable", "subscription", "digital", "bundle", "external", "grouped"])
      .optional(),
  });
  const productSalesProductBackordersSchema = z.object({
    backorders: z.enum(["no", "notify", "allow"]).default("no"),
  });
  const productSalesCategoriesSchema = z.object({
    categories: z.array(idSchema).optional(),
  });
  try {
    for (let offset = 0; offset < productIds.length; offset += 100) {
      const rows = await storage.getDocuments(
        productCollection.name,
        productIds.slice(offset, offset + 100),
      );
      for (const row of rows) {
        const parsedTitle = productSalesProductTitleSchema.safeParse(row.doc);
        if (parsedTitle.success) {
          const parsedBackorders = productSalesProductBackordersSchema.safeParse(row.doc);
          let categoryIds: Array<string> = [];
          if (includeProductCategories) {
            const parsedCategories = productSalesCategoriesSchema.safeParse(row.doc);
            if (!parsedCategories.success) {
              throw new Error("A product category assignment is malformed.");
            }
            categoryIds = [...new Set(parsedCategories.data.categories ?? [])];
          }
          productDetails.set(row.id, {
            title: parsedTitle.data.title,
            ...(parsedTitle.data.sku ? { sku: parsedTitle.data.sku } : null),
            ...(parsedTitle.data.productType
              ? { productType: parsedTitle.data.productType }
              : null),
            categoryIds,
            backorders: parsedBackorders.success ? parsedBackorders.data.backorders : undefined,
          });
        } else if (kind === "category") {
          throw new Error("A product required for category reporting is malformed.");
        }
      }
    }
    if (kind === "category" && productDetails.size !== productIds.length) {
      throw new Error("A product required for category reporting is unavailable.");
    }
  } catch {
    throw new CmsError(
      kind === "category"
        ? "Product category report catalog lookup is unavailable."
        : "Product sales report catalog lookup is unavailable.",
      "INTERNAL",
    );
  }

  const categoryById = new Map<string, { name: string; parentId?: string }>();
  const categoriesByVariant = new Map<
    string,
    { productId: string; categoryIds: ReadonlyArray<string> }
  >();
  if (kind === "category") {
    let pending = new Set([...productDetails.values()].flatMap(({ categoryIds }) => categoryIds));
    try {
      while (pending.size > 0) {
        const batch = [...pending].slice(0, 100);
        pending = new Set([...pending].slice(100));
        const rows = await storage.getDocuments(productCategoryCollection.name, batch);
        if (rows.length !== batch.length) {
          throw new Error("A referenced product category is unavailable.");
        }
        const categorySchema = z.object({
          name: z.string().trim().min(1).max(500),
          parent: z.union([idSchema, z.literal("")]).optional(),
        });
        for (const row of rows) {
          const parsed = categorySchema.safeParse(row.doc);
          if (!parsed.success) {
            throw new Error("A product category is malformed.");
          }
          categoryById.set(row.id, {
            name: parsed.data.name,
            ...(parsed.data.parent ? { parentId: parsed.data.parent } : null),
          });
          if (parsed.data.parent && !categoryById.has(parsed.data.parent)) {
            pending.add(parsed.data.parent);
          }
        }
      }

      for (const [variantId, variant] of variantById) {
        const product = variant.productId ? productDetails.get(variant.productId) : undefined;
        if (!variant.productId || !product) {
          continue;
        }
        const ancestorIds = new Set<string>();
        for (const directCategoryId of product.categoryIds) {
          let categoryId: string | undefined = directCategoryId;
          const visited = new Set<string>();
          while (categoryId) {
            if (visited.has(categoryId) || visited.size >= 100) {
              throw new Error("The product category hierarchy is cyclic or too deep.");
            }
            visited.add(categoryId);
            const category = categoryById.get(categoryId);
            if (!category) {
              throw new Error("A referenced product category is unavailable.");
            }
            ancestorIds.add(categoryId);
            categoryId = category.parentId;
          }
        }
        categoriesByVariant.set(variantId, {
          productId: variant.productId,
          categoryIds: [...ancestorIds],
        });
      }
    } catch {
      throw new CmsError("Product category report catalog lookup is unavailable.", "INTERNAL");
    }
  } else if (!includeAllItems) {
    const directCategoryIds = [
      ...new Set([...productDetails.values()].flatMap(({ categoryIds }) => categoryIds)),
    ];
    try {
      for (let offset = 0; offset < directCategoryIds.length; offset += 100) {
        const batch = directCategoryIds.slice(offset, offset + 100);
        const rows = await storage.getDocuments(productCategoryCollection.name, batch);
        if (rows.length !== batch.length) {
          throw new Error("A referenced product category is unavailable.");
        }
        const categorySchema = z.object({ name: z.string().trim().min(1).max(500) });
        for (const row of rows) {
          const parsed = categorySchema.safeParse(row.doc);
          if (!parsed.success) {
            throw new Error("A product category is malformed.");
          }
          categoryById.set(row.id, { name: parsed.data.name });
        }
      }
    } catch {
      throw new CmsError("Product sales report category lookup is unavailable.", "INTERNAL");
    }
  }

  const categoriesForProduct = (productId: string | null | undefined) =>
    productId
      ? (productDetails.get(productId)?.categoryIds ?? []).flatMap((categoryId) => {
          const category = categoryById.get(categoryId);
          return category ? [{ categoryId, categoryName: category.name }] : [];
        })
      : [];

  const productByVariant = new Map(
    variantIds.map((variantId) => [variantId, variantById.get(variantId)?.productId ?? null]),
  );
  const productData = kind === "product" ? productSalesReportInputSchema.parse(input) : undefined;
  let currentStockByProduct = new Map<
    string,
    Array<z.infer<typeof productSalesVariantInventorySchema> | null>
  >();
  if (productData?.groupBy === "product") {
    try {
      currentStockByProduct = await loadProductSalesCurrentStockByProduct(storage, productIds);
    } catch {
      throw new CmsError("Product sales report stock lookup is unavailable.", "INTERNAL");
    }
  }

  const report =
    kind === "category"
      ? buildProductSalesReport({
          orders,
          startDate,
          endDate,
          timeZone,
          categoriesByVariant,
        })
      : buildProductSalesReport({
          orders,
          startDate,
          endDate,
          timeZone,
          productByVariant,
        });
  if (kind === "category") {
    const categoryData = categorySalesReportInputSchema.parse(input);
    const dailyTotalsByCurrency = includeAllItems
      ? []
      : buildProductSalesDailyTotals({
          orders,
          startDate,
          endDate,
          timeZone,
        });
    const hourlyTotalsBySlot =
      includeAllItems || startDate !== endDate
        ? []
        : buildProductSalesHourlyTotals({ orders, date: startDate, timeZone });
    const normalizedSearch = data.search?.toLocaleLowerCase();
    const allCategoryItems = (report.categoryItems ?? []).flatMap((item) => {
      const category = categoryById.get(item.categoryId);
      if (!category) {
        return [];
      }
      return [{ ...item, categoryName: category.name }];
    });
    const comparisonIds = new Set(categoryData.comparisonCategoryIds ?? []);
    const sortBy = categoryData.sortBy ?? "itemsSold";
    const direction = data.direction ?? (sortBy === "category" ? "asc" : "desc");
    const sortCategoryItems = (items: typeof allCategoryItems) =>
      [...items].sort((left, right) => {
        const primaryOrder = (() => {
          switch (sortBy) {
            case "category":
              return left.categoryName.localeCompare(right.categoryName);
            case "products":
              return left.products - right.products;
            case "itemsSold":
              return left.itemsSold - right.itemsSold;
            case "netSales":
              return left.netSales - right.netSales;
            case "orders":
              return left.orders - right.orders;
          }
        })();
        const order =
          primaryOrder ||
          left.categoryId.localeCompare(right.categoryId) ||
          left.currency.localeCompare(right.currency);
        return direction === "asc" ? order : -order;
      });
    const categoryItems = allCategoryItems.filter(
      (item) =>
        (!categoryData.categoryId || item.categoryId === categoryData.categoryId) &&
        (!normalizedSearch || item.categoryName.toLocaleLowerCase().includes(normalizedSearch)),
    );
    const sorted = sortCategoryItems(categoryItems);
    const comparisonItems = sortCategoryItems(
      allCategoryItems.filter((item) => comparisonIds.has(item.categoryId)),
    );
    const offset = Number(data.cursor ?? "0");
    if (!Number.isSafeInteger(offset)) {
      throw new CmsError("The category report cursor is invalid.", "BAD_REQUEST");
    }
    const limit = data.limit ?? (kind === "category" ? 25 : 20);
    const pageItems = includeAllItems ? sorted : sorted.slice(offset, offset + limit);
    const { categoryItems: _categoryItems, ...summary } = report;
    return {
      ...summary,
      ...(weekStartsOn !== undefined ? { weekStartsOn } : null),
      dailyTotalsByCurrency,
      hourlyTotalsBySlot,
      items: pageItems,
      totalItems: sorted.length,
      comparisonItems,
      nextCursor: includeAllItems
        ? null
        : offset + pageItems.length < sorted.length
          ? String(offset + pageItems.length)
          : null,
    };
  }

  const items = baseReport.items.map((item) => {
    const variant = variantById.get(item.variantId);
    const productId = variant?.productId ?? null;
    const stock = productSalesCurrentStock(
      variant?.inventory ?? null,
      productId ? productDetails.get(productId)?.backorders : undefined,
    );
    return {
      ...item,
      productId,
      productTitle:
        (variant?.productId && productDetails.get(variant.productId)?.title) || "Archived product",
      sku: variant?.sku,
      ...stock,
      ...(!includeAllItems ? { categories: categoriesForProduct(productId) } : null),
    };
  });
  if (!productData) {
    throw new CmsError("The product sales report input is invalid.", "INTERNAL");
  }
  const groupBy = productData.groupBy ?? "variant";
  const normalizedSearch = productData.search?.toLocaleLowerCase();
  const soldSkusByProduct = new Map<string, Set<string>>();
  for (const item of items) {
    if (item.productId && item.sku) {
      const skus = soldSkusByProduct.get(item.productId) ?? new Set<string>();
      skus.add(item.sku);
      soldSkusByProduct.set(item.productId, skus);
    }
  }
  const productItems = (report.productItems ?? []).map((item) => {
    const product = item.productId ? productDetails.get(item.productId) : undefined;
    const soldSkus = item.productId ? soldSkusByProduct.get(item.productId) : undefined;
    return {
      ...item,
      sku: product?.sku ?? (soldSkus?.size === 1 ? [...soldSkus][0] : null),
      productTitle: item.productId ? (product?.title ?? "Archived product") : "Unlinked variants",
      ...productSalesCurrentStockForVariants(
        item.productId ? (currentStockByProduct.get(item.productId) ?? []) : [],
        item.productId ? productDetails.get(item.productId)?.backorders : undefined,
      ),
      ...(!includeAllItems ? { categories: categoriesForProduct(item.productId) } : null),
    };
  });
  const comparisonProductIds = new Set(productData.comparisonProductIds ?? []);
  const categoryFilterIds = productData.categoryIds ?? [];
  const categoryFilterMatch = productData.categoryMatch ?? "all";
  const matchesCategoryFilter = (productId: string | null | undefined) => {
    if (categoryFilterIds.length === 0) {
      return true;
    }
    const assignedCategoryIds = new Set(
      productId ? (productDetails.get(productId)?.categoryIds ?? []) : [],
    );
    return categoryFilterMatch === "all"
      ? categoryFilterIds.every((categoryId) => assignedCategoryIds.has(categoryId))
      : categoryFilterIds.some((categoryId) => assignedCategoryIds.has(categoryId));
  };
  const matchesProductChartSegment = (productId: string) => {
    const productTitle = productDetails.get(productId)?.title ?? "Archived product";
    return (
      comparisonProductIds.has(productId) &&
      (!productData.productId || productData.productId === productId) &&
      matchesCategoryFilter(productId) &&
      (!normalizedSearch || productTitle.toLocaleLowerCase().includes(normalizedSearch))
    );
  };
  const includeChartVariant = (variantId: string, productId: string | null) => {
    if (
      (productData.productId && productData.productId !== productId) ||
      (groupBy === "product" &&
        comparisonProductIds.size > 0 &&
        (!productId || !comparisonProductIds.has(productId))) ||
      !matchesCategoryFilter(productId)
    ) {
      return false;
    }
    if (!normalizedSearch) {
      return true;
    }
    const productTitle = productId
      ? (productDetails.get(productId)?.title ?? "Archived product")
      : groupBy === "product"
        ? "Unlinked variants"
        : "Archived product";
    return (
      productTitle.toLocaleLowerCase().includes(normalizedSearch) ||
      (groupBy === "variant" &&
        (variantById.get(variantId)?.sku ?? "").toLocaleLowerCase().includes(normalizedSearch))
    );
  };
  const chartHasFilters = Boolean(
    productData.productId ||
    normalizedSearch ||
    categoryFilterIds.length ||
    (groupBy === "product" && comparisonProductIds.size),
  );
  const dailyTotalsByCurrency = includeAllItems
    ? []
    : chartHasFilters
      ? buildFilteredProductSalesDailyTotals({
          orders,
          startDate,
          endDate,
          timeZone,
          productByVariant,
          includeVariant: includeChartVariant,
        })
      : buildProductSalesDailyTotals({ orders, startDate, endDate, timeZone });
  const hourlyTotalsBySlot =
    includeAllItems || startDate !== endDate
      ? []
      : chartHasFilters
        ? buildFilteredProductSalesHourlyTotals({
            orders,
            date: startDate,
            timeZone,
            productByVariant,
            includeVariant: includeChartVariant,
          })
        : buildProductSalesHourlyTotals({ orders, date: startDate, timeZone });
  const dailyTotalsByProduct =
    groupBy === "product" && comparisonProductIds.size > 1
      ? buildFilteredProductSalesDailyTotalsByProduct({
          orders,
          startDate,
          endDate,
          timeZone,
          productByVariant,
          includeProduct: matchesProductChartSegment,
        })
      : undefined;
  const hourlyTotalsByProductSlot =
    groupBy === "product" && comparisonProductIds.size > 1 && startDate === endDate
      ? buildFilteredProductSalesHourlyTotalsByProduct({
          orders,
          date: startDate,
          timeZone,
          productByVariant,
          includeProduct: matchesProductChartSegment,
        })
      : undefined;
  const isSelectedVariableProduct =
    groupBy === "variant" &&
    productData.productId !== undefined &&
    productDetails.get(productData.productId)?.productType === "variable";
  const variationChartItems = isSelectedVariableProduct
    ? [
        ...new Map(
          items
            .filter((item) => includeChartVariant(item.variantId, item.productId))
            .map(({ variantId, sku }) => [variantId, { variantId, sku }] as const),
        ).values(),
      ].sort((left, right) => left.variantId.localeCompare(right.variantId))
    : undefined;
  const dailyTotalsByVariant =
    isSelectedVariableProduct && productData.productId && !includeAllItems
      ? buildFilteredProductSalesDailyTotalsByVariant({
          orders,
          startDate,
          endDate,
          timeZone,
          productId: productData.productId,
          productByVariant,
          includeVariant: includeChartVariant,
        })
      : undefined;
  const hourlyTotalsByVariantSlot =
    isSelectedVariableProduct && productData.productId && !includeAllItems && startDate === endDate
      ? buildFilteredProductSalesHourlyTotalsByVariant({
          orders,
          date: startDate,
          timeZone,
          productId: productData.productId,
          productByVariant,
          includeVariant: includeChartVariant,
        })
      : undefined;
  const filtered =
    groupBy === "product"
      ? productItems.filter(
          (item) =>
            (!productData.productId || item.productId === productData.productId) &&
            matchesCategoryFilter(item.productId) &&
            (!normalizedSearch || item.productTitle.toLocaleLowerCase().includes(normalizedSearch)),
        )
      : items.filter(
          (item) =>
            (!productData.productId || item.productId === productData.productId) &&
            matchesCategoryFilter(item.productId) &&
            (!normalizedSearch ||
              item.productTitle.toLocaleLowerCase().includes(normalizedSearch) ||
              item.sku?.toLocaleLowerCase().includes(normalizedSearch)),
        );
  const sortBy = productData.sortBy ?? "itemsSold";
  const direction = data.direction ?? (["product", "sku"].includes(sortBy) ? "asc" : "desc");
  const sorted = [...filtered].sort((left, right) => {
    const primaryOrder = (() => {
      switch (sortBy) {
        case "product":
          return left.productTitle.localeCompare(right.productTitle);
        case "sku":
          return (left.sku ?? "").localeCompare(right.sku ?? "");
        case "itemsSold":
          return left.itemsSold - right.itemsSold;
        case "netSales":
          return left.netSales - right.netSales;
        case "orders":
          return left.orders - right.orders;
        case "variationsSold":
          return (
            ("variationsSold" in left ? left.variationsSold : 0) -
            ("variationsSold" in right ? right.variationsSold : 0)
          );
      }
    })();
    const order =
      primaryOrder ||
      ("variantId" in left ? left.variantId : (left.productId ?? "")).localeCompare(
        "variantId" in right ? right.variantId : (right.productId ?? ""),
      ) ||
      left.currency.localeCompare(right.currency);
    return direction === "asc" ? order : -order;
  });
  const comparisonItems = productItems
    .filter(
      (item) =>
        item.productId !== null &&
        comparisonProductIds.has(item.productId) &&
        matchesCategoryFilter(item.productId),
    )
    .sort((left, right) => {
      const primaryOrder = (() => {
        switch (sortBy) {
          case "product":
            return left.productTitle.localeCompare(right.productTitle);
          case "sku":
            return (left.sku ?? "").localeCompare(right.sku ?? "");
          case "itemsSold":
            return left.itemsSold - right.itemsSold;
          case "netSales":
            return left.netSales - right.netSales;
          case "orders":
            return left.orders - right.orders;
          case "variationsSold":
            return left.variationsSold - right.variationsSold;
        }
      })();
      const order =
        primaryOrder ||
        (left.productId ?? "").localeCompare(right.productId ?? "") ||
        left.currency.localeCompare(right.currency);
      return direction === "asc" ? order : -order;
    });
  const offset = Number(data.cursor ?? "0");
  if (!Number.isSafeInteger(offset)) {
    throw new CmsError("The product report cursor is invalid.", "BAD_REQUEST");
  }
  const limit = data.limit ?? 20;
  const pageItems = includeAllItems ? sorted : sorted.slice(offset, offset + limit);
  const { productItems: _productItems, ...summary } = report;
  return {
    ...summary,
    groupBy,
    ...(weekStartsOn !== undefined ? { weekStartsOn } : null),
    dailyTotalsByCurrency,
    hourlyTotalsBySlot,
    ...(dailyTotalsByProduct ? { dailyTotalsByProduct } : null),
    ...(hourlyTotalsByProductSlot ? { hourlyTotalsByProductSlot } : null),
    ...(variationChartItems ? { variationChartItems } : null),
    ...(dailyTotalsByVariant ? { dailyTotalsByVariant } : null),
    ...(hourlyTotalsByVariantSlot ? { hourlyTotalsByVariantSlot } : null),
    items: pageItems,
    ...(groupBy === "product" ? { comparisonItems } : null),
    totalItems: sorted.length,
    nextCursor: includeAllItems
      ? null
      : offset + pageItems.length < sorted.length
        ? String(offset + pageItems.length)
        : null,
  };
}

async function exportProductSalesReportCsv(
  config: OrderAdministrationConfig,
  input: unknown,
  context: CmsOpContext,
) {
  const data = productSalesCsvInputSchema.parse(input);
  const groupBy = data.groupBy ?? "variant";
  const report = await runProductSalesReport(
    config,
    { ...data, groupBy },
    context,
    "product",
    true,
  );
  const sortBy = data.sortBy ?? "itemsSold";
  const direction = data.direction ?? (sortBy === "product" || sortBy === "sku" ? "asc" : "desc");

  if (groupBy === "product") {
    const productItems = report.items.filter(
      (item): item is Extract<(typeof report.items)[number], { variationsSold: number }> =>
        "variationsSold" in item,
    );
    if (productItems.length !== report.items.length) {
      throw new CmsError("Product sales CSV rows are unavailable.", "INTERNAL");
    }
    return buildProductSalesCsvExport({
      report: { ...report, items: productItems },
      groupBy: "product",
      ...(data.search ? { search: data.search } : null),
      ...(data.productId ? { productId: data.productId } : null),
      ...(data.categoryIds ? { categoryIds: data.categoryIds } : null),
      ...(data.categoryMatch ? { categoryMatch: data.categoryMatch } : null),
      sortBy,
      direction,
    });
  }

  if (sortBy === "variationsSold") {
    throw new CmsError("The variant sales CSV sort field is unavailable.", "BAD_REQUEST");
  }
  const variantItems = report.items.filter(
    (item): item is Extract<(typeof report.items)[number], { variantId: string }> =>
      "variantId" in item,
  );
  if (variantItems.length !== report.items.length) {
    throw new CmsError("Product sales CSV rows are unavailable.", "INTERNAL");
  }
  return buildProductSalesCsvExport({
    report: { ...report, items: variantItems },
    ...(data.search ? { search: data.search } : null),
    ...(data.productId ? { productId: data.productId } : null),
    ...(data.categoryIds ? { categoryIds: data.categoryIds } : null),
    ...(data.categoryMatch ? { categoryMatch: data.categoryMatch } : null),
    groupBy: "variant",
    sortBy,
    direction,
  });
}

async function exportCategorySalesReportCsv(
  config: OrderAdministrationConfig,
  input: unknown,
  context: CmsOpContext,
) {
  const data = categorySalesCsvInputSchema.parse(input);
  const report = await runProductSalesReport(config, data, context, "category", true);
  const categoryItems = report.items.filter(
    (item): item is Extract<(typeof report.items)[number], { categoryId: string }> =>
      "categoryId" in item,
  );
  if (categoryItems.length !== report.items.length) {
    throw new CmsError("Category sales CSV rows are unavailable.", "INTERNAL");
  }
  const sortBy = data.sortBy ?? "itemsSold";
  const direction = data.direction ?? (sortBy === "category" ? "asc" : "desc");
  return buildCategorySalesCsvExport({
    report: { ...report, items: categoryItems },
    ...(data.search ? { search: data.search } : null),
    ...(data.categoryId ? { categoryId: data.categoryId } : null),
    sortBy,
    direction,
  });
}

const reportOrderStatuses = [
  "pending",
  "on-hold",
  "processing",
  "paid",
  "fulfilled",
  "cancelled",
  "refunded",
  "partially_refunded",
] as const;
const reportPaymentStatuses = [
  "unpaid",
  "authorized",
  "paid",
  "no_payment_required",
  "failed",
  "refunded",
  "partially_refunded",
] as const;

function requireStaffOrderAccess(context: CmsOpContext) {
  const { request, session } = context;
  if (
    !request ||
    !["api", "human"].includes(context.actor) ||
    session.agent ||
    !session.isAuthenticated ||
    !session.user ||
    !session.role ||
    !session.permissions.includes("content.read") ||
    session.scope?.apiKeyId ||
    (session.scope?.collections && !session.scope.collections.includes("order"))
  ) {
    throw new CmsError("Authorized staff order access is required.", "FORBIDDEN");
  }
  return { request, session };
}

function productSalesExportJobNotFound(): never {
  throw new CmsError("The product sales export is unavailable.", "NOT_FOUND");
}

function productSalesCsvExportJobIdentity(storeId: string, requesterId: string, requestId: string) {
  const requestKey = createHash("sha256")
    .update(`${storeId}\0${requesterId}\0${requestId}`)
    .digest("hex");
  const hex = requestKey.slice(0, 32).split("");
  hex[12] = "5";
  hex[16] = ((Number.parseInt(hex[16] ?? "0", 16) & 0x3) | 0x8).toString(16);
  const jobId = `${hex.slice(0, 8).join("")}-${hex.slice(8, 12).join("")}-${hex.slice(12, 16).join("")}-${hex.slice(16, 20).join("")}-${hex.slice(20).join("")}`;
  return { jobId, requestKey };
}

async function existingReportCsvExportRequest(
  jobId: string,
  requestKey: string,
  storeId: string,
  requesterId: string,
  reportKind: "product" | "category" | "downloads" | "orders",
  requestData:
    | z.infer<typeof productSalesCsvInputSchema>
    | z.infer<typeof categorySalesCsvInputSchema>
    | z.infer<typeof downloadReportCsvInputSchema>
    | z.infer<typeof orderCsvInputSchema>,
) {
  const row = await getStorage().then((storage) =>
    storage.getDocument(productSalesReportCsvExportJobCollection.name, jobId),
  );
  const parsed = productSalesCsvExportJobSchema.safeParse(row?.doc);
  if (!row || row.deletedAt || !parsed.success) {
    return null;
  }
  if (
    parsed.data.requestKey !== requestKey ||
    parsed.data.storeId !== storeId ||
    parsed.data.requesterId !== requesterId ||
    parsed.data.reportKind !== reportKind
  ) {
    throw new CmsError("The report CSV export request could not be reused.", "CONFLICT");
  }
  if (JSON.stringify(parsed.data.requestData) !== JSON.stringify(requestData)) {
    throw new CmsError(
      "An export request ID cannot be reused with different report filters.",
      "CONFLICT",
    );
  }
  return { status: parsed.data.status, jobId } as const;
}

function safeProductSalesExportUrl(value: string) {
  try {
    const url = new URL(value);
    const localDevelopmentHost = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (
      (url.protocol !== "https:" && !(localDevelopmentHost && url.protocol === "http:")) ||
      url.username ||
      url.password ||
      url.hash
    ) {
      throw new Error("The product sales export URL must use a secure host URL.");
    }
    return url.toString();
  } catch {
    throw new CmsError(
      "Background product sales exports require a valid HTTPS report URL.",
      "NOT_CONFIGURED",
    );
  }
}

function productSalesCsvExportJobRevision(value: unknown) {
  const parsed = z.object({ _revision: z.int().nonnegative() }).passthrough().safeParse(value);
  if (!parsed.success) {
    throw new CmsError("The product sales export state is unavailable.", "INTERNAL");
  }
  return parsed.data._revision;
}

async function persistProductSalesCsvExportJob(
  id: string,
  job: z.infer<typeof productSalesCsvExportJobSchema>,
  expectedRevision: number,
) {
  const storage = await getStorage();
  await storage.transaction(async (transaction) => {
    if (!transaction.lockCollection) {
      throw new CmsError("Product sales exports require collection locks.", "NOT_CONFIGURED");
    }
    await transaction.lockCollection(productSalesReportCsvExportJobCollection.name);
    const current = await transaction.getDocument(
      productSalesReportCsvExportJobCollection.name,
      id,
    );
    if ((current ? productSalesCsvExportJobRevision(current.doc) : 0) !== expectedRevision) {
      throw new CmsError("The product sales export state changed; retry the request.", "CONFLICT");
    }
    await commitDocument(productSalesReportCsvExportJobCollection.name, id, job, {
      actor: "tancommerce-product-sales-csv-export",
      ctx: productSalesCsvExportContext,
      expectedRevision,
      expectedPendingVersion: 0,
    });
  });
}

async function enqueueReportCsvExport(
  reportKind: "product" | "category" | "downloads" | "orders",
  requestId: string,
  requestData:
    | z.infer<typeof productSalesCsvInputSchema>
    | z.infer<typeof categorySalesCsvInputSchema>
    | z.infer<typeof downloadReportCsvInputSchema>
    | z.infer<typeof orderCsvInputSchema>,
  context: CmsOpContext,
  backgroundExport: NonNullable<OrderAdministrationConfig["backgroundExport"]>,
  storeId: string,
) {
  const { session } = requireStaffOrderAccess(context);
  const requesterId = session.user?.id;
  if (!requesterId) {
    throw new CmsError("A signed-in staff account is required for CSV export.", "FORBIDDEN");
  }
  let currentSession: CmsSession | null;
  try {
    currentSession = await backgroundExport.resolveStaffSession(requesterId);
  } catch {
    throw new CmsError(
      "The host cannot revalidate staff identity for background CSV delivery.",
      "NOT_CONFIGURED",
    );
  }
  if (!currentExportStaffSession(currentSession, requesterId)) {
    throw new CmsError(
      "The host cannot revalidate staff identity for background CSV delivery.",
      "NOT_CONFIGURED",
    );
  }
  const { jobId, requestKey } = productSalesCsvExportJobIdentity(storeId, requesterId, requestId);
  const existing = await existingReportCsvExportRequest(
    jobId,
    requestKey,
    storeId,
    requesterId,
    reportKind,
    requestData,
  );
  if (existing) {
    return existing;
  }
  if (
    !z.email().safeParse(currentSession.user?.email).success ||
    getMailAdapter() === noopMailAdapter
  ) {
    throw new CmsError(
      "Background CSV delivery requires a staff email address and configured mail adapter.",
      "NOT_CONFIGURED",
    );
  }
  const urlForJob =
    reportKind === "category"
      ? backgroundExport.urlForCategoryJob
      : reportKind === "downloads"
        ? backgroundExport.urlForDownloadJob
        : reportKind === "orders"
          ? backgroundExport.urlForOrderJob
          : backgroundExport.urlForJob;
  if (!urlForJob) {
    throw new CmsError(
      `The host has not configured an authenticated ${reportKind} report URL.`,
      "NOT_CONFIGURED",
    );
  }
  let reportUrl: string;
  try {
    reportUrl = safeProductSalesExportUrl(urlForJob(jobId));
  } catch {
    throw new CmsError(
      `Background ${reportKind} sales exports require a valid HTTPS report URL.`,
      "NOT_CONFIGURED",
    );
  }
  const now = Date.now();
  const job = {
    storeId,
    requesterId,
    requestKey,
    reportKind,
    requestData,
    orderIds: {},
    status: "queued" as const,
    attempts: 0,
    nextAttemptAt: now,
    createdAt: now,
    mailStatus: "pending" as const,
    mailAttempts: 0,
    failureCode: "none" as const,
    reportUrl,
    published: false as const,
  };
  try {
    await persistProductSalesCsvExportJob(jobId, job, 0);
  } catch (error) {
    const raced = await existingReportCsvExportRequest(
      jobId,
      requestKey,
      storeId,
      requesterId,
      reportKind,
      requestData,
    );
    if (raced) {
      return raced;
    }
    throw error;
  }
  return { status: "queued" as const, jobId };
}

async function exportBackgroundOrderCsv(
  config: OrderAdministrationConfig,
  session: CmsSession,
  input: z.infer<typeof orderCsvInputSchema>,
) {
  const background = config.backgroundExport;
  if (!background?.listFilteredOrders) {
    throw new CmsError("Background order discovery is unavailable.", "FORBIDDEN");
  }
  const filters = await resolveOrderListFilters(input.filters);
  const orderIds: Array<string> = [];
  const seenIds = new Set<string>();
  const seenCursors = new Set<string>();
  const chunks: Array<string> = [];
  let header = "";
  let cursor: string | undefined;
  let rowCount = 0;
  do {
    if (seenCursors.size >= 100) {
      return { status: "limit_exceeded" as const };
    }
    const page = z
      .strictObject({
        orderIds: z.array(idSchema).max(50),
        nextCursor: z.string().min(1).max(1024).nullable(),
      })
      .parse(
        await background.listFilteredOrders({
          session,
          cursor,
          limit: 50,
          status: input.filters.status,
          search: input.filters.search,
          ...filters,
        }),
      );
    const orders = [];
    for (const orderId of page.orderIds) {
      if (seenIds.has(orderId)) {
        throw new CmsError("Order export discovery did not advance.", "CONFLICT");
      }
      seenIds.add(orderId);
      orderIds.push(orderId);
      if (orderIds.length > 5000) {
        return { status: "limit_exceeded" as const };
      }
      const order = await readAuthorizedStoreOrder({
        orderId,
        filters,
        authorize: ({ transaction, orderId: id }) =>
          background.authorize({ session, transaction, orderId: id }),
      }).catch((error: unknown) => {
        if (error instanceof CmsError && error.code === "NOT_FOUND") {
          throw new CmsError("Order export authorization was revoked.", "FORBIDDEN");
        }
        throw error;
      });
      if (input.filters.status && order.status !== input.filters.status) {
        throw new CmsError("Order export discovery changed.", "CONFLICT");
      }
      rowCount += input.kind === "lines" ? Math.max(1, order.items.length) : 1;
      if (rowCount > 50_000) {
        return { status: "limit_exceeded" as const };
      }
      orders.push(order);
    }
    const csv =
      input.kind === "lines"
        ? serializeOrderLinesCsv(orders)
        : serializeOrderSummariesCsv(orders.map(storeOrderSummary));
    const separator = csv.indexOf("\r\n") + 2;
    if (!header) {
      header = csv.slice(0, separator);
    }
    chunks.push(csv.slice(separator));
    if (page.nextCursor && (!page.orderIds.length || seenCursors.has(page.nextCursor))) {
      throw new CmsError("Order export discovery did not advance.", "CONFLICT");
    }
    cursor = page.nextCursor ?? undefined;
    if (cursor) {
      seenCursors.add(cursor);
    }
  } while (cursor);
  return {
    status: "ready" as const,
    csv: header + chunks.join(""),
    rowCount,
    orderIds,
    fileName: "tancommerce-order-" + input.kind + ".csv",
  };
}

async function readOwnedOrderCsvJob(jobId: string, storeId: string, session: CmsSession) {
  const row = await getStorage().then((storage) =>
    storage.getDocument(productSalesReportCsvExportJobCollection.name, jobId),
  );
  const parsed = productSalesCsvExportJobSchema.safeParse(row?.doc);
  if (
    !row ||
    row.deletedAt ||
    !parsed.success ||
    parsed.data.storeId !== storeId ||
    parsed.data.requesterId !== session.user?.id ||
    parsed.data.reportKind !== "orders"
  ) {
    return productSalesExportJobNotFound();
  }
  return parsed.data;
}

function productSalesCsvExportJobOperations(config: OrderAdministrationConfig, storeId: string) {
  if (!config.backgroundExport) {
    return [];
  }
  const backgroundExport = config.backgroundExport;
  return [
    defineOp({
      name: "tancommerceRequestOrderCsvExport",
      method: "POST",
      access: "public",
      description: "Queue a private filtered order CSV for the current staff user.",
      input: orderCsvRequestSchema,
      async run(input, context) {
        if (!backgroundExport.listFilteredOrders || !backgroundExport.urlForOrderJob) {
          throw new CmsError("Background order export is not configured.", "NOT_CONFIGURED");
        }
        const { requestId, ...data } = orderCsvRequestSchema.parse(input);
        return enqueueReportCsvExport(
          "orders",
          requestId,
          data,
          context,
          backgroundExport,
          storeId,
        );
      },
    }),
    defineOp({
      name: "tancommerceGetOrderCsvExportJob",
      method: "GET",
      access: "public",
      description: "Read the current staff user's private order export status.",
      input: productSalesCsvExportJobIdSchema,
      async run(input, context) {
        const { session } = requireStaffOrderAccess(context);
        const job = await readOwnedOrderCsvJob(input.jobId, storeId, session);
        return {
          status: job.expiresAt && job.expiresAt <= Date.now() ? ("expired" as const) : job.status,
          mailStatus: job.mailStatus,
          ...(job.rowCount === undefined ? null : { rowCount: job.rowCount }),
          ...(job.expiresAt === undefined ? null : { expiresAt: job.expiresAt }),
          ...(job.failureCode === "none" ? null : { failureCode: job.failureCode }),
        };
      },
    }),
    defineOp({
      name: "tancommerceDownloadOrderCsvExport",
      method: "GET",
      access: "public",
      description: "Download an owned order export after rechecking each order grant.",
      input: productSalesCsvExportJobIdSchema,
      async run(input, context) {
        const staff = requireStaffOrderAccess(context);
        const job = await readOwnedOrderCsvJob(input.jobId, storeId, staff.session);
        if (
          job.status !== "ready" ||
          !job.expiresAt ||
          job.expiresAt <= Date.now() ||
          !job.csv ||
          !job.fileName ||
          !job.orderIds.ids
        ) {
          return productSalesExportJobNotFound();
        }
        for (const orderId of job.orderIds.ids) {
          await readAuthorizedStoreOrder({
            orderId,
            authorize: ({ transaction, orderId: id }) =>
              config.authorize({ ...staff, transaction, orderId: id }),
          });
        }
        return { status: "ready" as const, fileName: job.fileName, csv: job.csv };
      },
    }),
    defineOp({
      name: "tancommerceRequestProductSalesReportCsvExport",
      method: "POST",
      access: "public",
      description:
        "Queue a private multi-page product sales CSV export for the current staff user.",
      input: productSalesCsvExportRequestSchema,
      async run(input, context) {
        const parsedRequest = productSalesCsvExportRequestSchema.parse(input);
        const { requestId, ...data } = parsedRequest;
        return enqueueReportCsvExport(
          "product",
          requestId,
          data,
          context,
          backgroundExport,
          storeId,
        );
      },
    }),
    defineOp({
      name: "tancommerceRequestCategorySalesReportCsvExport",
      method: "POST",
      access: "public",
      description:
        "Queue a private multi-page category sales CSV export for the current staff user.",
      input: categorySalesCsvExportRequestSchema,
      async run(input, context) {
        const parsedRequest = categorySalesCsvExportRequestSchema.parse(input);
        const { requestId, ...data } = parsedRequest;
        return enqueueReportCsvExport(
          "category",
          requestId,
          data,
          context,
          backgroundExport,
          storeId,
        );
      },
    }),
    defineOp({
      name: "tancommerceRequestDownloadReportCsvExport",
      method: "POST",
      access: "public",
      description:
        "Queue a private multi-page recorded-download CSV export for the current staff user.",
      input: downloadReportCsvExportRequestSchema,
      async run(input, context) {
        const parsedRequest = downloadReportCsvExportRequestSchema.parse(input);
        const { requestId, ...data } = parsedRequest;
        return enqueueReportCsvExport(
          "downloads",
          requestId,
          data,
          context,
          backgroundExport,
          storeId,
        );
      },
    }),
    defineOp({
      name: "tancommerceGetProductSalesReportCsvExportJob",
      method: "GET",
      access: "public",
      description: "Read the current staff user's private product sales export status.",
      input: productSalesCsvExportJobIdSchema,
      async run(input, context) {
        const { session } = requireStaffOrderAccess(context);
        const row = await getStorage().then((storage) =>
          storage.getDocument(productSalesReportCsvExportJobCollection.name, input.jobId),
        );
        const parsed = productSalesCsvExportJobSchema.safeParse(row?.doc);
        if (
          !row ||
          row.deletedAt ||
          !parsed.success ||
          parsed.data.storeId !== storeId ||
          parsed.data.requesterId !== session.user?.id ||
          parsed.data.reportKind !== "product"
        ) {
          return productSalesExportJobNotFound();
        }
        const job = parsed.data;
        const expired = Boolean(job.expiresAt && job.expiresAt <= Date.now());
        return {
          status: expired ? ("expired" as const) : job.status,
          ...(job.fileName
            ? {
                fileName: job.fileName,
                rowCount: job.rowCount ?? 0,
                complete: job.complete ?? false,
              }
            : null),
          ...(job.expiresAt === undefined || job.expiresAt === 0
            ? null
            : { expiresAt: job.expiresAt }),
          mailStatus: job.mailStatus,
          ...(job.failureCode !== "none" ? { failureCode: job.failureCode } : null),
        };
      },
    }),
    defineOp({
      name: "tancommerceDownloadProductSalesReportCsvExport",
      method: "GET",
      access: "public",
      description:
        "Download a ready, unexpired product sales export owned by the current staff user.",
      input: productSalesCsvExportJobIdSchema,
      async run(input, context) {
        const { session } = requireStaffOrderAccess(context);
        const row = await getStorage().then((storage) =>
          storage.getDocument(productSalesReportCsvExportJobCollection.name, input.jobId),
        );
        const parsed = productSalesCsvExportJobSchema.safeParse(row?.doc);
        if (
          !row ||
          row.deletedAt ||
          !parsed.success ||
          parsed.data.storeId !== storeId ||
          parsed.data.requesterId !== session.user?.id ||
          parsed.data.reportKind !== "product"
        ) {
          return productSalesExportJobNotFound();
        }
        const job = parsed.data;
        if (
          job.status !== "ready" ||
          job.expiresAt === undefined ||
          job.expiresAt <= Date.now() ||
          !job.csv ||
          !job.fileName
        ) {
          return productSalesExportJobNotFound();
        }
        return { status: "ready" as const, fileName: job.fileName, csv: job.csv };
      },
    }),
    defineOp({
      name: "tancommerceGetCategorySalesReportCsvExportJob",
      method: "GET",
      access: "public",
      description: "Read the current staff user's private category sales export status.",
      input: productSalesCsvExportJobIdSchema,
      async run(input, context) {
        const { session } = requireStaffOrderAccess(context);
        const row = await getStorage().then((storage) =>
          storage.getDocument(productSalesReportCsvExportJobCollection.name, input.jobId),
        );
        const parsed = productSalesCsvExportJobSchema.safeParse(row?.doc);
        if (
          !row ||
          row.deletedAt ||
          !parsed.success ||
          parsed.data.storeId !== storeId ||
          parsed.data.requesterId !== session.user?.id ||
          parsed.data.reportKind !== "category"
        ) {
          return productSalesExportJobNotFound();
        }
        const job = parsed.data;
        const expired = Boolean(job.expiresAt && job.expiresAt <= Date.now());
        return {
          status: expired ? ("expired" as const) : job.status,
          ...(job.fileName
            ? {
                fileName: job.fileName,
                rowCount: job.rowCount ?? 0,
                complete: job.complete ?? false,
              }
            : null),
          ...(job.expiresAt === undefined || job.expiresAt === 0
            ? null
            : { expiresAt: job.expiresAt }),
          mailStatus: job.mailStatus,
          ...(job.failureCode !== "none" ? { failureCode: job.failureCode } : null),
        };
      },
    }),
    defineOp({
      name: "tancommerceDownloadCategorySalesReportCsvExport",
      method: "GET",
      access: "public",
      description:
        "Download a ready, unexpired category sales export owned by the current staff user.",
      input: productSalesCsvExportJobIdSchema,
      async run(input, context) {
        const { session } = requireStaffOrderAccess(context);
        const row = await getStorage().then((storage) =>
          storage.getDocument(productSalesReportCsvExportJobCollection.name, input.jobId),
        );
        const parsed = productSalesCsvExportJobSchema.safeParse(row?.doc);
        if (
          !row ||
          row.deletedAt ||
          !parsed.success ||
          parsed.data.storeId !== storeId ||
          parsed.data.requesterId !== session.user?.id ||
          parsed.data.reportKind !== "category"
        ) {
          return productSalesExportJobNotFound();
        }
        const job = parsed.data;
        if (
          job.status !== "ready" ||
          job.expiresAt === undefined ||
          job.expiresAt <= Date.now() ||
          !job.csv ||
          !job.fileName
        ) {
          return productSalesExportJobNotFound();
        }
        return { status: "ready" as const, fileName: job.fileName, csv: job.csv };
      },
    }),
    defineOp({
      name: "tancommerceGetDownloadReportCsvExportJob",
      method: "GET",
      access: "public",
      description: "Read the current staff user's private downloads report export status.",
      input: productSalesCsvExportJobIdSchema,
      async run(input, context) {
        const { session } = requireStaffDownloadReportAccess(context);
        const row = await getStorage().then((storage) =>
          storage.getDocument(productSalesReportCsvExportJobCollection.name, input.jobId),
        );
        const parsed = productSalesCsvExportJobSchema.safeParse(row?.doc);
        if (
          !row ||
          row.deletedAt ||
          !parsed.success ||
          parsed.data.storeId !== storeId ||
          parsed.data.requesterId !== session.user?.id ||
          parsed.data.reportKind !== "downloads"
        ) {
          return productSalesExportJobNotFound();
        }
        const job = parsed.data;
        const expired = Boolean(job.expiresAt && job.expiresAt <= Date.now());
        return {
          status: expired ? ("expired" as const) : job.status,
          ...(job.fileName ? { fileName: job.fileName, rowCount: job.rowCount ?? 0 } : null),
          ...(job.expiresAt === undefined || job.expiresAt === 0
            ? null
            : { expiresAt: job.expiresAt }),
          mailStatus: job.mailStatus,
          ...(job.failureCode !== "none" ? { failureCode: job.failureCode } : null),
        };
      },
    }),
    defineOp({
      name: "tancommerceDownloadDownloadReportCsvExport",
      method: "GET",
      access: "public",
      description:
        "Download a ready, unexpired recorded-download export owned by the current staff user.",
      input: productSalesCsvExportJobIdSchema,
      async run(input, context) {
        const { session } = requireStaffDownloadReportAccess(context);
        const row = await getStorage().then((storage) =>
          storage.getDocument(productSalesReportCsvExportJobCollection.name, input.jobId),
        );
        const parsed = productSalesCsvExportJobSchema.safeParse(row?.doc);
        if (
          !row ||
          row.deletedAt ||
          !parsed.success ||
          parsed.data.storeId !== storeId ||
          parsed.data.requesterId !== session.user?.id ||
          parsed.data.reportKind !== "downloads"
        ) {
          return productSalesExportJobNotFound();
        }
        const job = parsed.data;
        if (
          job.status !== "ready" ||
          job.expiresAt === undefined ||
          job.expiresAt <= Date.now() ||
          !job.csv ||
          !job.fileName
        ) {
          return productSalesExportJobNotFound();
        }
        return { status: "ready" as const, fileName: job.fileName, csv: job.csv };
      },
    }),
  ];
}

async function transitionProductSalesCsvExportJob(
  id: string,
  update: (
    job: z.infer<typeof productSalesCsvExportJobSchema>,
  ) => z.infer<typeof productSalesCsvExportJobSchema> | null,
) {
  const storage = await getStorage();
  return storage.transaction(async (transaction) => {
    if (!transaction.lockCollection) {
      throw new CmsError("Product sales exports require collection locks.", "NOT_CONFIGURED");
    }
    await transaction.lockCollection(productSalesReportCsvExportJobCollection.name);
    const row = await transaction.getDocument(productSalesReportCsvExportJobCollection.name, id);
    const parsed = productSalesCsvExportJobSchema.safeParse(row?.doc);
    if (!row || row.deletedAt || !parsed.success) {
      return null;
    }
    const next = update(parsed.data);
    if (!next) {
      return null;
    }
    await commitDocument(productSalesReportCsvExportJobCollection.name, id, next, {
      actor: "tancommerce-product-sales-csv-export",
      ctx: productSalesCsvExportContext,
      expectedRevision: productSalesCsvExportJobRevision(row.doc),
      expectedPendingVersion: 0,
    });
    return next;
  });
}

function currentExportStaffSession(
  session: CmsSession | null,
  userId: string,
): session is CmsSession {
  return Boolean(
    session?.isAuthenticated &&
    session.user?.id === userId &&
    session.role &&
    session.permissions.includes("content.read") &&
    !session.agent &&
    !session.scope?.apiKeyId &&
    (!session.scope?.collections || session.scope.collections.includes("order")),
  );
}

async function claimProductSalesCsvExportJob(id: string, now: number) {
  return transitionProductSalesCsvExportJob(id, (job) => {
    const due =
      (job.status === "queued" && (job.nextAttemptAt ?? 0) <= now) ||
      (job.status === "processing" && (job.leaseUntil ?? 0) <= now);
    if (!due) {
      return null;
    }
    if (job.attempts >= productSalesCsvExportMaxAttempts) {
      const failed = { ...job, status: "failed" as const, failureCode: "processing" as const };
      failed.leaseUntil = 0;
      failed.nextAttemptAt = 0;
      return failed;
    }
    const next = {
      ...job,
      status: "processing" as const,
      attempts: job.attempts + 1,
      leaseUntil: now + productSalesCsvExportLeaseMs,
    };
    next.nextAttemptAt = 0;
    return next;
  });
}

async function finishProductSalesCsvExportJob(
  id: string,
  claimedLeaseUntil: number,
  update: (
    job: z.infer<typeof productSalesCsvExportJobSchema>,
  ) => z.infer<typeof productSalesCsvExportJobSchema>,
) {
  return transitionProductSalesCsvExportJob(id, (job) => {
    if (job.status !== "processing" || job.leaseUntil !== claimedLeaseUntil) {
      return null;
    }
    const next = update(job);
    next.leaseUntil = 0;
    return next;
  });
}

async function processProductSalesCsvExportJob(
  id: string,
  storeId: string,
  config: OrderAdministrationConfig,
  now: number,
) {
  const backgroundExport = config.backgroundExport;
  if (!backgroundExport) {
    return "skipped" as const;
  }
  const job = await claimProductSalesCsvExportJob(id, now);
  if (!job || job.status !== "processing" || job.leaseUntil === undefined) {
    return "skipped" as const;
  }
  try {
    const session = await backgroundExport.resolveStaffSession(job.requesterId);
    if (!currentExportStaffSession(session, job.requesterId)) {
      await finishProductSalesCsvExportJob(id, job.leaseUntil, (current) => ({
        ...current,
        status: "failed",
        failureCode: "authorization_revoked",
      }));
      return "failed" as const;
    }
    const workerConfig: OrderAdministrationConfig = {
      ...config,
      listAuthorizedOrders: (input) =>
        backgroundExport.listAuthorizedOrders({
          session,
          ...(input.purpose ? { purpose: input.purpose } : null),
          ...(input.cursor ? { cursor: input.cursor } : null),
          limit: input.limit,
          placedAtFrom: input.placedAtFrom ?? "",
          placedAtBefore: input.placedAtBefore ?? "",
        }),
      authorize: (input) =>
        backgroundExport.authorize({
          session,
          transaction: input.transaction,
          orderId: input.orderId,
        }),
    };
    const request = new Request("https://tancommerce-scheduler.invalid/");
    const context: CmsOpContext = {
      actor: "human",
      request,
      session,
      access: accessContext({ session }),
    };
    const exported =
      job.reportKind === "category"
        ? await exportCategorySalesReportCsv(
            workerConfig,
            categorySalesCsvInputSchema.parse(job.requestData),
            context,
          )
        : job.reportKind === "orders"
          ? await exportBackgroundOrderCsv(
              workerConfig,
              session,
              orderCsvInputSchema.parse(job.requestData),
            )
          : job.reportKind === "downloads"
            ? await exportDownloadReportCsvForStore(
                storeId,
                downloadReportCsvInputSchema.parse(job.requestData),
                context,
              )
            : await exportProductSalesReportCsv(
                workerConfig,
                productSalesCsvInputSchema.parse(job.requestData),
                context,
              );
    if (exported.status === "limit_exceeded") {
      await finishProductSalesCsvExportJob(id, job.leaseUntil, (current) => ({
        ...current,
        status: "failed",
        failureCode: "row_limit",
      }));
      return "failed" as const;
    }
    await finishProductSalesCsvExportJob(id, job.leaseUntil, (current) => ({
      ...current,
      storeId,
      status: "ready",
      csv: exported.csv,
      ...("orderIds" in exported ? { orderIds: { ids: exported.orderIds } } : null),
      fileName: exported.fileName,
      rowCount: exported.rowCount,
      complete: "complete" in exported ? exported.complete : true,
      completedAt: now,
      expiresAt: now + productSalesCsvExportTtlMs,
      mailStatus: "pending",
      mailNextAttemptAt: now,
      failureCode: "none",
    }));
    return "ready" as const;
  } catch (error) {
    const authorizationRevoked = error instanceof CmsError && error.code === "FORBIDDEN";
    await finishProductSalesCsvExportJob(id, job.leaseUntil, (current) => {
      const exhausted = current.attempts >= productSalesCsvExportMaxAttempts;
      const next = {
        ...current,
        status: authorizationRevoked || exhausted ? ("failed" as const) : ("queued" as const),
        failureCode: authorizationRevoked
          ? ("authorization_revoked" as const)
          : ("processing" as const),
        ...(authorizationRevoked || exhausted
          ? null
          : {
              nextAttemptAt:
                now + Math.min(60 * 60_000, 1000 * 2 ** Math.min(current.attempts, 12)),
            }),
      };
      next.leaseUntil = 0;
      return next;
    });
    return "failed" as const;
  }
}

async function claimProductSalesCsvExportEmail(id: string, now: number) {
  return transitionProductSalesCsvExportJob(id, (job) => {
    const due =
      job.status === "ready" &&
      ((job.mailStatus === "pending" && (job.mailNextAttemptAt ?? 0) <= now) ||
        (job.mailStatus === "sending" && (job.mailLeaseUntil ?? 0) <= now));
    if (!due) {
      return null;
    }
    if (job.mailAttempts >= productSalesCsvExportMaxAttempts) {
      const failed = { ...job, mailStatus: "failed" as const, failureCode: "email" as const };
      failed.mailLeaseUntil = 0;
      failed.mailNextAttemptAt = 0;
      return failed;
    }
    const next = {
      ...job,
      mailStatus: "sending" as const,
      mailAttempts: job.mailAttempts + 1,
      mailLeaseUntil: now + productSalesCsvExportLeaseMs,
    };
    next.mailNextAttemptAt = 0;
    return next;
  });
}

async function processProductSalesCsvExportEmail(
  id: string,
  config: OrderAdministrationConfig,
  now: number,
) {
  const backgroundExport = config.backgroundExport;
  if (!backgroundExport) {
    return "skipped" as const;
  }
  const job = await claimProductSalesCsvExportEmail(id, now);
  if (!job || job.status !== "ready" || job.mailLeaseUntil === undefined) {
    return "skipped" as const;
  }
  try {
    const session = await backgroundExport.resolveStaffSession(job.requesterId);
    const email = session?.user?.email;
    if (
      !currentExportStaffSession(session, job.requesterId) ||
      typeof email !== "string" ||
      !z.email().safeParse(email).success
    ) {
      await transitionProductSalesCsvExportJob(id, (current) => {
        if (current.mailStatus !== "sending" || current.mailLeaseUntil !== job.mailLeaseUntil) {
          return null;
        }
        const next = {
          ...current,
          mailStatus: "failed" as const,
          failureCode: "authorization_revoked" as const,
        };
        next.mailLeaseUntil = 0;
        next.mailNextAttemptAt = 0;
        return next;
      });
      return "failed" as const;
    }
    if (getMailAdapter() === noopMailAdapter) {
      throw new Error("The mail adapter is unavailable.");
    }
    await sendMail({
      to: email,
      subject:
        job.reportKind === "orders"
          ? "Your order CSV is ready"
          : `Your ${job.reportKind} sales report CSV is ready`,
      text: `Your ${job.reportKind} CSV is ready. Open the authenticated staff page to download it: ${job.reportUrl}`,
      idempotencyKey:
        job.reportKind === "orders"
          ? `tancommerce-order-csv-export-${id}`
          : `tancommerce-${job.reportKind}-sales-export-${id}`,
    });
    await transitionProductSalesCsvExportJob(id, (current) => {
      if (current.mailStatus !== "sending" || current.mailLeaseUntil !== job.mailLeaseUntil) {
        return null;
      }
      const next = {
        ...current,
        mailStatus: "sent" as const,
      };
      next.mailLeaseUntil = 0;
      next.mailNextAttemptAt = 0;
      return next;
    });
    return "sent" as const;
  } catch {
    await transitionProductSalesCsvExportJob(id, (current) => {
      if (current.mailStatus !== "sending" || current.mailLeaseUntil !== job.mailLeaseUntil) {
        return null;
      }
      const exhausted = current.mailAttempts >= productSalesCsvExportMaxAttempts;
      const next = {
        ...current,
        mailStatus: exhausted ? ("failed" as const) : ("pending" as const),
        failureCode: "email" as const,
        ...(exhausted
          ? null
          : {
              mailNextAttemptAt:
                now + Math.min(60 * 60_000, 1000 * 2 ** Math.min(current.mailAttempts, 12)),
            }),
      };
      next.mailLeaseUntil = 0;
      return next;
    });
    return "failed" as const;
  }
}

async function expireProductSalesCsvExportJobs(storeId: string, now: number) {
  const storage = await getStorage();
  const page = await storage.queryDocuments({
    collections: [productSalesReportCsvExportJobCollection.name],
    where: [
      { field: "storeId", value: storeId, scalar: true },
      { field: "status", value: "ready", scalar: true },
      { field: "expiresAt", op: "lte", value: now, scalar: true },
    ],
    sort: { field: "id", dir: "asc" },
    limit: 25,
  });
  let expired = 0;
  for (const row of page.items) {
    const updated = await transitionProductSalesCsvExportJob(row.id, (job) => {
      const next = { ...job, status: "expired" as const };
      next.csv = "";
      next.orderIds = {};
      return next;
    });
    if (updated?.status === "expired") {
      expired += 1;
    }
  }
  return expired;
}

/** Process durable product-report CSV jobs and email notices from a native CMS scheduler. */
export async function processDueProductSalesReportCsvExports(
  storeId: string,
  config: OrderAdministrationConfig,
  now = Date.now(),
) {
  if (!config.backgroundExport) {
    return { processed: 0, ready: 0, failed: 0, emailed: 0, expired: 0 };
  }
  const storage = await getStorage();
  const queued = await storage.queryDocuments({
    collections: [productSalesReportCsvExportJobCollection.name],
    where: [
      { field: "storeId", value: storeId, scalar: true },
      { field: "status", value: "queued", scalar: true },
      { field: "nextAttemptAt", op: "lte", value: now, scalar: true },
    ],
    sort: { field: "id", dir: "asc" },
    limit: 10,
  });
  const interrupted =
    queued.items.length >= 10
      ? { items: [] as typeof queued.items }
      : await storage.queryDocuments({
          collections: [productSalesReportCsvExportJobCollection.name],
          where: [
            { field: "storeId", value: storeId, scalar: true },
            { field: "status", value: "processing", scalar: true },
            { field: "leaseUntil", op: "lte", value: now, scalar: true },
          ],
          sort: { field: "id", dir: "asc" },
          limit: 10 - queued.items.length,
        });
  let ready = 0;
  let failed = 0;
  for (const row of [...queued.items, ...interrupted.items]) {
    const result = await processProductSalesCsvExportJob(row.id, storeId, config, now);
    if (result === "ready") {
      ready += 1;
    }
    if (result === "failed") {
      failed += 1;
    }
  }
  const readyJobs = await storage.queryDocuments({
    collections: [productSalesReportCsvExportJobCollection.name],
    where: [
      { field: "storeId", value: storeId, scalar: true },
      { field: "status", value: "ready", scalar: true },
      { field: "mailStatus", value: "pending", scalar: true },
      { field: "mailNextAttemptAt", op: "lte", value: now, scalar: true },
      { field: "expiresAt", op: "gt", value: now, scalar: true },
    ],
    sort: { field: "id", dir: "asc" },
    limit: 10,
  });
  const mailRetries =
    readyJobs.items.length >= 10
      ? { items: [] as typeof readyJobs.items }
      : await storage.queryDocuments({
          collections: [productSalesReportCsvExportJobCollection.name],
          where: [
            { field: "storeId", value: storeId, scalar: true },
            { field: "status", value: "ready", scalar: true },
            { field: "mailStatus", value: "sending", scalar: true },
            { field: "mailLeaseUntil", op: "lte", value: now, scalar: true },
            { field: "expiresAt", op: "gt", value: now, scalar: true },
          ],
          sort: { field: "id", dir: "asc" },
          limit: 10 - readyJobs.items.length,
        });
  let emailed = 0;
  for (const row of [...readyJobs.items, ...mailRetries.items]) {
    if ((await processProductSalesCsvExportEmail(row.id, config, now)) === "sent") {
      emailed += 1;
    }
  }
  const expired = await expireProductSalesCsvExportJobs(storeId, now);
  return {
    processed: queued.items.length + interrupted.items.length,
    ready,
    failed,
    emailed,
    expired,
  };
}

export function productSalesReportCsvExportEventHandlers(
  storeId: string,
  config: OrderAdministrationConfig,
): Array<EventHandlerDefinition> {
  if (!config.backgroundExport) {
    return [];
  }
  const suffix = createHash("sha256").update(storeId).digest("hex").slice(0, 12);
  return [
    defineEventHandler({
      id: `tancommerce.product-sales-csv-export-${suffix}`,
      on: "cron",
      schedule: "*/5 * * * *",
      maxAttempts: 10,
      async run() {
        await processDueProductSalesReportCsvExports(storeId, config);
      },
    }),
  ];
}

function requireStaffOrderFulfillmentAccess(context: CmsOpContext) {
  const staff = requireStaffOrderAccess(context);
  if (!context.session.permissions.includes("content.publish")) {
    throw new CmsError("Order completion requires the CMS publish permission.", "FORBIDDEN");
  }
  return staff;
}

function requireStaffOrderNoteAccess(context: CmsOpContext) {
  const staff = requireStaffOrderAccess(context);
  if (!context.session.permissions.includes("content.publish")) {
    throw new CmsError("Order note creation requires the CMS publish permission.", "FORBIDDEN");
  }
  return staff;
}

function requireStaffDownloadReportAccess(context: CmsOpContext) {
  const staff = requireStaffOrderAccess(context);
  if (!STAFF_ROLES.some((role) => role === staff.session.role)) {
    throw new CmsError("Download reports require an authenticated CMS staff session.", "FORBIDDEN");
  }
  return staff;
}

function requireStaffDownloadAccess(context: CmsOpContext) {
  const staff = requireStaffDownloadReportAccess(context);
  if (!staff.session.permissions.includes("content.publish") || !staff.session.user?.id) {
    throw new CmsError("Download access changes require CMS publish permission.", "FORBIDDEN");
  }
  return staff;
}

async function readStoreDownloadReportEvents(
  storeId: string,
  startDate: string,
  endDate: string,
  orderId: string | undefined,
  orderNumber: string | undefined,
  customerEmailSearch: string | undefined,
  productSearch: string | undefined,
  filterMatch: "all" | "any",
  sortBy: "date" | "productTitle",
  session: CmsOpContext["session"],
) {
  const timeZone = await loadStoreTimeZone();
  const range = storeCalendarDateRange({ startDate, endDate, timeZone });
  if (!range) {
    throw new CmsError("The download report date range is invalid.", "BAD_REQUEST");
  }

  let storage;
  try {
    storage = await getStorage();
  } catch {
    throw new CmsError("Download report data is unavailable.", "INTERNAL");
  }
  let storageCursor: string | undefined;
  const seenCursors = new Set<string>();
  const seenEvents = new Set<string>();
  const events: Array<{
    eventId: string;
    orderId: string;
    productId: string;
    variantId: string;
    fileName: string;
    downloadNumber: number;
    authorizedAt: string;
  }> = [];
  while (true) {
    let page: Awaited<ReturnType<typeof storage.queryDocuments>>;
    try {
      page = await storage.queryDocuments({
        collections: [downloadDeliveryEventCollection.name],
        where: [
          { field: "storeId", op: "eq", value: storeId, scalar: true },
          { field: "authorizedAt", op: "gte", value: range.startInclusive, scalar: true },
          { field: "authorizedAt", op: "lt", value: range.endExclusive, scalar: true },
          ...(orderId &&
          (filterMatch === "all" || (!productSearch && !orderNumber && !customerEmailSearch))
            ? [{ field: "orderId", op: "eq" as const, value: orderId, scalar: true }]
            : []),
        ],
        sort: { field: "authorizedAt", dir: "desc" },
        limit: 100,
        ...(storageCursor ? { cursor: storageCursor } : null),
      });
    } catch {
      throw new CmsError("Download report data is unavailable.", "INTERNAL");
    }
    const parsedPage = z
      .object({
        items: z.array(z.object({ id: idSchema, doc: z.record(z.string(), z.unknown()) })),
        nextCursor: z.string().min(1).max(1024).optional(),
      })
      .safeParse(page);
    if (!parsedPage.success || parsedPage.data.items.length > 100) {
      throw new CmsError("Download report data is unavailable.", "INTERNAL");
    }
    for (const row of parsedPage.data.items) {
      if (seenEvents.has(row.id)) {
        throw new CmsError("Download report discovery returned a duplicate event.", "INTERNAL");
      }
      seenEvents.add(row.id);
      const event = downloadReportEventDataSchema.safeParse(row.doc);
      if (!event.success || event.data.storeId !== storeId) {
        throw new CmsError("Download report data is malformed.", "CONFLICT");
      }
      events.push({
        eventId: row.id,
        orderId: event.data.orderId,
        productId: event.data.productId,
        variantId: event.data.variantId,
        fileName: event.data.fileName,
        downloadNumber: event.data.downloadNumber,
        authorizedAt: event.data.authorizedAt,
      });
    }
    if (!parsedPage.data.nextCursor) {
      break;
    }
    if (
      parsedPage.data.items.length === 0 ||
      parsedPage.data.nextCursor === storageCursor ||
      seenCursors.has(parsedPage.data.nextCursor)
    ) {
      throw new CmsError("Download report discovery is unavailable.", "INTERNAL");
    }
    storageCursor = parsedPage.data.nextCursor;
    seenCursors.add(storageCursor);
  }
  let reportEvents = events;
  if (orderNumber || customerEmailSearch) {
    const orderIds = [...new Set(reportEvents.map(({ orderId: id }) => id))];
    const requestedOrderIds = new Set(orderIds);
    const orderNumbers = new Map<string, string>();
    const customerEmails = new Map<string, string>();
    const seenOrderIds = new Set<string>();
    try {
      for (let offset = 0; offset < orderIds.length; offset += 100) {
        const rows = await storage.getDocuments(
          orderCollection.name,
          orderIds.slice(offset, offset + 100),
        );
        for (const row of rows) {
          const order = z
            .object({ id: idSchema, doc: z.record(z.string(), z.unknown()) })
            .safeParse(row);
          if (!order.success || !requestedOrderIds.has(order.data.id)) {
            throw new Error("Download report order discovery returned malformed data.");
          }
          if (seenOrderIds.has(order.data.id)) {
            throw new Error("Download report order discovery returned a duplicate order.");
          }
          seenOrderIds.add(order.data.id);
          if (orderNumber) {
            const parsedOrderNumber = z
              .object({ orderNumber: z.string().trim().min(1).max(256) })
              .safeParse(order.data.doc);
            if (!parsedOrderNumber.success) {
              throw new Error("Download report order data is malformed.");
            }
            orderNumbers.set(order.data.id, parsedOrderNumber.data.orderNumber);
          }
          if (customerEmailSearch) {
            const parsedCustomerEmail = z
              .object({
                customerEmail: z.preprocess(
                  (email) => (email === "" ? undefined : email),
                  z.email().max(254).nullable().optional(),
                ),
              })
              .safeParse(order.data.doc);
            if (!parsedCustomerEmail.success) {
              throw new Error("Download report order data is malformed.");
            }
            if (parsedCustomerEmail.data.customerEmail) {
              customerEmails.set(order.data.id, parsedCustomerEmail.data.customerEmail);
            }
          }
        }
      }
    } catch {
      throw new CmsError("Download report order lookup is unavailable.", "INTERNAL");
    }
    reportEvents = reportEvents.map((event) => {
      const number = orderNumbers.get(event.orderId);
      const customerEmail = customerEmails.get(event.orderId);
      return {
        ...event,
        ...(number ? { orderNumber: number } : null),
        ...(customerEmail ? { customerEmail } : null),
      };
    });
  }
  if (productSearch || sortBy === "productTitle") {
    const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
    assertCollectionAccess(session, productCollection.name, "read");
    const productIds = [...new Set(reportEvents.map(({ productId }) => productId))];
    const requestedProductIds = new Set(productIds);
    const titles = new Map<string, string>();
    const seenProductIds = new Set<string>();
    try {
      for (let offset = 0; offset < productIds.length; offset += 100) {
        const rows = await storage.getDocuments(
          productCollection.name,
          productIds.slice(offset, offset + 100),
        );
        for (const row of rows) {
          const product = z
            .object({ id: idSchema, doc: z.record(z.string(), z.unknown()) })
            .safeParse(row);
          if (!product.success || !requestedProductIds.has(product.data.id)) {
            throw new Error("Download report product discovery returned malformed data.");
          }
          if (seenProductIds.has(product.data.id)) {
            throw new Error("Download report product discovery returned a duplicate product.");
          }
          seenProductIds.add(product.data.id);
          const parsedTitle = z
            .object({ title: z.string().trim().min(1).max(500) })
            .safeParse(product.data.doc);
          if (!parsedTitle.success) {
            throw new Error("Download report product data is malformed.");
          }
          titles.set(product.data.id, parsedTitle.data.title);
        }
      }
    } catch {
      throw new CmsError("Download report product lookup is unavailable.", "INTERNAL");
    }
    const normalizedSearch = productSearch?.toLowerCase();
    const applyProductSearchDuringDiscovery = filterMatch === "all" || !orderId;
    const titledEvents = reportEvents.flatMap((event) => {
      const productTitle = titles.get(event.productId);
      if (!productTitle) {
        return normalizedSearch && applyProductSearchDuringDiscovery ? [] : [event];
      }
      if (
        normalizedSearch &&
        applyProductSearchDuringDiscovery &&
        !productTitle.toLowerCase().includes(normalizedSearch)
      ) {
        return [];
      }
      return [{ ...event, productTitle }];
    });
    return {
      events: titledEvents,
      timeZone,
    };
  }
  return { events: reportEvents, timeZone };
}

async function exportDownloadReportCsvForStore(
  storeId: string,
  input: unknown,
  context: CmsOpContext,
) {
  const staff = requireStaffDownloadReportAccess(context);
  const {
    startDate,
    endDate,
    orderId,
    orderNumber,
    customerEmailSearch,
    productSearch,
    filterMatch,
    sortBy,
    direction,
  } = downloadReportCsvInputSchema.parse(input);
  const resolvedFilterMatch = filterMatch ?? "all";
  const resolvedSortBy = sortBy ?? "date";
  const resolvedDirection = direction ?? "desc";
  const { events, timeZone } = await readStoreDownloadReportEvents(
    storeId,
    startDate,
    endDate,
    orderId,
    orderNumber,
    customerEmailSearch,
    productSearch,
    resolvedFilterMatch,
    resolvedSortBy,
    staff.session,
  );
  return buildDownloadReportCsvExport({
    events,
    startDate,
    endDate,
    timeZone,
    orderId,
    orderNumber,
    customerEmailSearch,
    productSearch,
    filterMatch: resolvedFilterMatch,
    sortBy: resolvedSortBy,
    direction: resolvedDirection,
  });
}

function orderTotalMinorUnits(value: string | undefined, currency: string | undefined) {
  if (value === undefined) {
    return undefined;
  }
  if (!currency) {
    throw new CmsError("Choose a currency for the order total range.", "BAD_REQUEST");
  }
  const digits = currencyMinorUnitDigits(currency);
  const [whole, fraction = ""] = value.split(".");
  const amount = Number(whole + fraction.padEnd(digits, "0"));
  if (fraction.length > digits || !Number.isSafeInteger(amount)) {
    throw new CmsError("The order total has invalid precision or range.", "BAD_REQUEST");
  }
  return amount;
}

async function resolveOrderListFilters(data: z.infer<typeof listInputSchema>) {
  const { paymentStatus, salesChannel, currency, placedFrom, placedThrough } = data;
  const amountMin = orderTotalMinorUnits(data.minTotal, currency);
  const amountMax = orderTotalMinorUnits(data.maxTotal, currency);
  if (amountMin !== undefined && amountMax !== undefined && amountMin > amountMax) {
    throw new CmsError("The order total range is invalid.", "BAD_REQUEST");
  }
  const base = { paymentStatus, salesChannel, currency, amountMin, amountMax };
  if (!placedFrom && !placedThrough) {
    return base;
  }
  const startDate = placedFrom ?? placedThrough ?? "";
  const endDate = placedThrough ?? startDate;
  const range = storeCalendarDateRange({ startDate, endDate, timeZone: await loadStoreTimeZone() });
  if (!range) {
    throw new CmsError("The order placement range is invalid.", "BAD_REQUEST");
  }
  return {
    ...base,
    ...(placedFrom ? { placedAtFrom: range.startInclusive } : null),
    ...(placedThrough ? { placedAtBefore: range.endExclusive } : null),
  };
}

export function orderAdministrationOps(config: OrderAdministrationConfig, storeId?: string) {
  return [
    defineOp({
      name: "tancommerceListAdminOrders",
      method: "GET",
      access: "public",
      description: "List order summaries in the current staff member's authorized host scope.",
      input: listInputSchema,
      async run(input, context) {
        const staff = requireStaffOrderAccess(context);
        const data = listInputSchema.parse(input);
        const limit = data.limit ?? 25;
        const filters = await resolveOrderListFilters(data);
        let page: { orderIds: Array<string>; nextCursor: string | null };
        try {
          page = z
            .strictObject({
              orderIds: z.array(idSchema).max(limit),
              nextCursor: z.string().min(1).max(1024).nullable(),
            })
            .parse(
              await config.listAuthorizedOrders({
                ...staff,
                cursor: data.cursor,
                limit,
                status: data.status,
                ...filters,
                search: data.search,
                ...(data.sort ? { sort: data.sort } : null),
              }),
            );
        } catch {
          throw new CmsError("Authorized order discovery is unavailable.", "INTERNAL");
        }
        if (new Set(page.orderIds).size !== page.orderIds.length) {
          throw new CmsError("Authorized order discovery is unavailable.", "INTERNAL");
        }
        const items = [];
        for (const orderId of page.orderIds) {
          try {
            const detail = await readAuthorizedStoreOrder({
              orderId,
              filters,
              authorize: ({ transaction, orderId: authorizedOrderId }) =>
                config.authorize({
                  ...staff,
                  transaction,
                  orderId: authorizedOrderId,
                }),
            });
            items.push(storeOrderSummary(detail));
          } catch (error) {
            if (!(error instanceof CmsError) || error.code !== "NOT_FOUND") {
              throw error;
            }
          }
        }
        return { items, nextCursor: page.nextCursor };
      },
    }),
    defineOp({
      name: "tancommerceGetAdminOrder",
      method: "GET",
      access: "public",
      description: "Read one order after host authorization in its storage transaction.",
      input: readInputSchema,
      async run(input, context) {
        const staff = requireStaffOrderAccess(context);
        const { orderId } = readInputSchema.parse(input);
        return readAuthorizedStoreOrder({
          orderId,
          includeShippingDestination: true,
          includeStripeDisputes: true,
          describeOrderLine: config.describeOrderLine,
          authorize: ({ transaction, orderId: authorizedOrderId }) =>
            config.authorize({
              ...staff,
              transaction,
              orderId: authorizedOrderId,
            }),
        });
      },
    }),
    defineOp({
      name: "tancommerceMarkAdminOrderFulfilled",
      method: "POST",
      access: "public",
      description:
        "Complete a paid single-store order after checking the host staff grant in its transaction.",
      input: readInputSchema,
      async run(input, context) {
        const staff = requireStaffOrderFulfillmentAccess(context);
        const { orderId } = readInputSchema.parse(input);
        return markAuthorizedStoreOrderFulfilled({
          orderId,
          authorize: ({ transaction, orderId: authorizedOrderId }) =>
            config.authorize({
              ...staff,
              transaction,
              orderId: authorizedOrderId,
            }),
        });
      },
    }),
    defineOp({
      name: "tancommerceListAdminOrderNotes",
      method: "GET",
      access: "public",
      description: "List private staff notes for one order after host authorization.",
      input: noteListInputSchema,
      async run(input, context) {
        const staff = requireStaffOrderAccess(context);
        const data = noteListInputSchema.parse(input);
        return listAuthorizedStoreOrderNotes({
          orderId: data.orderId,
          cursor: data.cursor,
          limit: data.limit ?? 50,
          authorize: ({ transaction, orderId }) =>
            config.authorize({ ...staff, transaction, orderId }),
        });
      },
    }),
    defineOp({
      name: "tancommerceAddAdminOrderNote",
      method: "POST",
      access: "public",
      description: "Add an append-only private staff note to a host-authorized order.",
      input: noteAddInputSchema,
      async run(input, context) {
        const staff = requireStaffOrderNoteAccess(context);
        const data = noteAddInputSchema.parse(input);
        const authorId = staff.session.user?.id;
        if (!authorId) {
          throw new CmsError(
            "Order note creation requires an authenticated staff identity.",
            "FORBIDDEN",
          );
        }
        return addAuthorizedStoreOrderNote({
          ...data,
          authorId,
          authorize: ({ transaction, orderId }) =>
            config.authorize({ ...staff, transaction, orderId }),
        });
      },
    }),
    defineOp({
      name: "tancommerceListAdminCustomerOrderNotes",
      method: "GET",
      access: "public",
      description: "List customer-visible notes for one order after host authorization.",
      input: noteListInputSchema,
      async run(input, context) {
        const staff = requireStaffOrderAccess(context);
        const data = noteListInputSchema.parse(input);
        return listAuthorizedStoreCustomerOrderNotes({
          orderId: data.orderId,
          cursor: data.cursor,
          limit: data.limit ?? 50,
          authorize: ({ transaction, orderId }) =>
            config.authorize({ ...staff, transaction, orderId }),
        });
      },
    }),
    defineOp({
      name: "tancommerceAddAdminCustomerOrderNote",
      method: "POST",
      access: "public",
      description:
        "Add a customer-visible order note and queue delivery to its recorded order email.",
      input: noteAddInputSchema,
      async run(input, context) {
        const staff = requireStaffOrderNoteAccess(context);
        const data = noteAddInputSchema.parse(input);
        const authorId = staff.session.user?.id;
        if (!authorId) {
          throw new CmsError(
            "Customer order note creation requires an authenticated staff identity.",
            "FORBIDDEN",
          );
        }
        return addAuthorizedStoreCustomerOrderNote({
          ...data,
          authorId,
          authorize: ({ transaction, orderId }) =>
            config.authorize({ ...staff, transaction, orderId }),
        });
      },
    }),
    defineOp({
      name: "tancommerceGetOrderStatusReport",
      method: "GET",
      access: "public",
      description:
        "Count host-authorized orders and payment outcomes for store-local calendar dates.",
      input: orderReportInputSchema,
      async run(input, context) {
        const staff = requireStaffOrderAccess(context);
        const { startDate, endDate } = orderReportInputSchema.parse(input);
        const timeZone = await loadStoreTimeZone();
        const range = storeCalendarDateRange({ startDate, endDate, timeZone });
        if (!range) {
          throw new CmsError("The order report date range is invalid.", "BAD_REQUEST");
        }

        let cursor: string | undefined;
        const seenCursors = new Set<string>();
        const seenOrderIds = new Set<string>();
        const statusCounts = new Map<string, number>(
          reportOrderStatuses.map((value) => [value, 0]),
        );
        const paymentCounts = new Map<string, number>(
          reportPaymentStatuses.map((value) => [value, 0]),
        );
        const orderMoneyByCurrency = new Map<
          string,
          {
            orderTotalAmount: bigint;
            recordedRefundAmount: bigint;
            stripeDisputeLostAmount: bigint;
          }
        >();
        const shippingOrders: Array<ShippingRevenueReportOrder> = [];
        let orderCount = 0;

        while (true) {
          let page: { orderIds: Array<string>; nextCursor: string | null };
          try {
            page = z
              .strictObject({
                orderIds: z.array(idSchema).max(50),
                nextCursor: z.string().min(1).max(1024).nullable(),
              })
              .parse(
                await listAuthorizedAnalyticsOrders(config, {
                  ...staff,
                  cursor,
                  limit: 50,
                  placedAtFrom: range.startInclusive,
                  placedAtBefore: range.endExclusive,
                }),
              );
          } catch {
            throw new CmsError("Authorized order report discovery is unavailable.", "INTERNAL");
          }
          if (
            new Set(page.orderIds).size !== page.orderIds.length ||
            (page.nextCursor !== null &&
              (page.orderIds.length === 0 ||
                page.nextCursor === cursor ||
                seenCursors.has(page.nextCursor)))
          ) {
            throw new CmsError("Authorized order report discovery is unavailable.", "INTERNAL");
          }

          for (const orderId of page.orderIds) {
            if (seenOrderIds.has(orderId)) {
              throw new CmsError("Authorized order report discovery is unavailable.", "INTERNAL");
            }
            seenOrderIds.add(orderId);
            let result: Awaited<ReturnType<typeof readAuthorizedStoreOrderForReport>>;
            try {
              result = await readAuthorizedStoreOrderForReport({
                orderId,
                authorize: ({ transaction, orderId: authorizedOrderId }) =>
                  config.authorize({ ...staff, transaction, orderId: authorizedOrderId }),
              });
            } catch (error) {
              if (error instanceof CmsError && error.code === "NOT_FOUND") {
                continue;
              }
              throw error;
            }
            const placedAt = Date.parse(result.placedAt);
            if (
              !Number.isFinite(placedAt) ||
              placedAt < Date.parse(range.startInclusive) ||
              placedAt >= Date.parse(range.endExclusive)
            ) {
              throw new CmsError("Authorized order report discovery is unavailable.", "INTERNAL");
            }
            const { status, paymentStatus } = result.summary;
            shippingOrders.push({
              orderId,
              placedAt: result.placedAt,
              status,
              paymentStatus,
              currency: result.summary.currency,
              refundedAmount: result.summary.refundedAmount,
              pricingSnapshot: result.pricingSnapshot,
              refundLedger: result.refundLedger,
              marketplaceRefundedAmount: result.marketplaceRefundedAmount,
            });
            statusCounts.set(status, (statusCounts.get(status) ?? 0) + 1);
            paymentCounts.set(paymentStatus, (paymentCounts.get(paymentStatus) ?? 0) + 1);
            orderCount += 1;
            if (!Number.isSafeInteger(orderCount)) {
              throw new CmsError("Order report totals exceed supported bounds.", "CONFLICT");
            }
            if (["paid", "partially_refunded", "refunded"].includes(paymentStatus)) {
              const recordedRefund = z
                .int()
                .nonnegative()
                .safe()
                .safeParse(
                  result.isMarketplace
                    ? (result.marketplaceRefundedAmount ?? result.summary.refundedAmount)
                    : result.summary.refundedAmount,
                );
              if (!recordedRefund.success || recordedRefund.data > result.summary.amount) {
                throw new CmsError("Order refund totals exceed the order amount.", "CONFLICT");
              }
              const money = orderMoneyByCurrency.get(result.summary.currency) ?? {
                orderTotalAmount: 0n,
                recordedRefundAmount: 0n,
                stripeDisputeLostAmount: 0n,
              };
              money.orderTotalAmount += BigInt(result.summary.amount);
              money.recordedRefundAmount += BigInt(recordedRefund.data);
              money.stripeDisputeLostAmount += BigInt(result.stripeDisputeLostAmount);
              orderMoneyByCurrency.set(result.summary.currency, money);
            }
          }

          if (page.nextCursor === null) {
            break;
          }
          seenCursors.add(page.nextCursor);
          cursor = page.nextCursor;
        }

        return {
          startDate,
          endDate,
          timeZone,
          orderCount,
          byStatus: reportOrderStatuses.map((status) => ({
            status,
            count: statusCounts.get(status) ?? 0,
          })),
          byPaymentStatus: reportPaymentStatuses.map((paymentStatus) => ({
            paymentStatus,
            count: paymentCounts.get(paymentStatus) ?? 0,
          })),
          orderMoneyByCurrency: [...orderMoneyByCurrency.entries()]
            .sort(([left], [right]) => left.localeCompare(right))
            .map(([currency, money]) => {
              const netAfterRecordedRefunds = money.orderTotalAmount - money.recordedRefundAmount;
              const netAfterRefundsAndDisputes =
                netAfterRecordedRefunds - money.stripeDisputeLostAmount;
              if (
                money.orderTotalAmount > BigInt(Number.MAX_SAFE_INTEGER) ||
                money.recordedRefundAmount > BigInt(Number.MAX_SAFE_INTEGER) ||
                netAfterRefundsAndDisputes < 0n
              ) {
                throw new CmsError(
                  "Order report money totals exceed supported bounds.",
                  "CONFLICT",
                );
              }
              return {
                currency,
                orderTotalAmount: Number(money.orderTotalAmount),
                recordedRefundAmount: Number(money.recordedRefundAmount),
                netAfterRecordedRefunds: Number(netAfterRecordedRefunds),
                stripeDisputeLostAmount: Number(money.stripeDisputeLostAmount),
                netAfterRefundsAndDisputes: Number(netAfterRefundsAndDisputes),
              };
            }),
          shippingSummary: buildShippingRevenueReport({
            orders: shippingOrders,
            startDate,
            endDate,
            timeZone,
          }),
        };
      },
    }),
    defineOp({
      name: "tancommerceGetOrderTaxReport",
      method: "GET",
      access: "public",
      description:
        "Summarize saved order tax and recorded refund-tax adjustments by store-local event date and rate for host-authorized orders.",
      input: orderReportInputSchema,
      async run(input, context) {
        const staff = requireStaffOrderAccess(context);
        const { startDate, endDate } = orderReportInputSchema.parse(input);
        const timeZone = await loadStoreTimeZone();
        const range = storeCalendarDateRange({ startDate, endDate, timeZone });
        if (!range) {
          throw new CmsError("The tax report date range is invalid.", "BAD_REQUEST");
        }

        let cursor: string | undefined;
        const seenCursors = new Set<string>();
        const seenOrderIds = new Set<string>();
        const orders: Array<OrderTaxReportFact> = [];
        while (true) {
          let page: { orderIds: Array<string>; nextCursor: string | null };
          try {
            page = z
              .strictObject({
                orderIds: z.array(idSchema).max(50),
                nextCursor: z.string().min(1).max(1024).nullable(),
              })
              .parse(
                await listAuthorizedAnalyticsOrders(config, {
                  ...staff,
                  cursor,
                  limit: 50,
                }),
              );
          } catch {
            throw new CmsError("Authorized tax report discovery is unavailable.", "INTERNAL");
          }
          if (
            new Set(page.orderIds).size !== page.orderIds.length ||
            (page.nextCursor !== null &&
              (page.orderIds.length === 0 ||
                page.nextCursor === cursor ||
                seenCursors.has(page.nextCursor)))
          ) {
            throw new CmsError("Authorized tax report discovery is unavailable.", "INTERNAL");
          }

          for (const orderId of page.orderIds) {
            if (seenOrderIds.has(orderId)) {
              throw new CmsError("Authorized tax report discovery is unavailable.", "INTERNAL");
            }
            seenOrderIds.add(orderId);
            let result: Awaited<ReturnType<typeof readAuthorizedStoreOrderTaxForReport>>;
            try {
              result = await readAuthorizedStoreOrderTaxForReport({
                orderId,
                authorize: ({ transaction, orderId: authorizedOrderId }) =>
                  config.authorize({ ...staff, transaction, orderId: authorizedOrderId }),
              });
            } catch (error) {
              if (error instanceof CmsError && error.code === "NOT_FOUND") {
                continue;
              }
              throw error;
            }
            const placedAt = Date.parse(result.placedAt);
            if (!Number.isFinite(placedAt)) {
              throw new CmsError("Authorized tax report discovery is unavailable.", "INTERNAL");
            }
            orders.push({
              orderId: result.summary.orderId,
              placedAt: result.placedAt,
              currency: result.summary.currency,
              status: result.summary.status,
              refundedAmount: result.summary.refundedAmount,
              pricingSnapshot: result.pricingSnapshot,
              refundLedger: result.refundLedger,
              isMarketplace: result.isMarketplace,
              marketplaceRefundedAmount: result.marketplaceRefundedAmount,
            });
          }

          if (page.nextCursor === null) {
            break;
          }
          seenCursors.add(page.nextCursor);
          cursor = page.nextCursor;
        }

        return buildOrderTaxReport({ orders, startDate, endDate, timeZone });
      },
    }),
    defineOp({
      name: "tancommerceGetProductSalesReport",
      method: "GET",
      access: "public",
      description:
        "Summarize saved product units and tax-exclusive net sales for host-authorized orders by store-local placement date.",
      input: productSalesReportInputSchema,
      async run(input, context) {
        return runProductSalesReport(config, input, context, "product");
      },
    }),
    defineOp({
      name: "tancommerceGetCategorySalesReport",
      method: "GET",
      access: "public",
      description:
        "Summarize saved product units and tax-exclusive net sales for host-authorized product categories by store-local placement date.",
      input: categorySalesReportInputSchema,
      async run(input, context) {
        return runProductSalesReport(config, input, context, "category");
      },
    }),
    defineOp({
      name: "tancommerceGetCouponSalesReport",
      method: "GET",
      access: "public",
      description:
        "Summarize saved coupon usage and accepted discounts for host-authorized orders by store-local placement date.",
      input: couponSalesReportInputSchema,
      async run(input, context) {
        const staff = requireStaffOrderAccess(context);
        const data = couponSalesReportInputSchema.parse(input);
        const timeZone = await loadStoreTimeZone();
        const range = storeCalendarDateRange({
          startDate: data.startDate,
          endDate: data.endDate,
          timeZone,
        });
        if (!range) {
          throw new CmsError("The coupon report date range is invalid.", "BAD_REQUEST");
        }

        let cursor: string | undefined;
        const seenCursors = new Set<string>();
        const seenOrderIds = new Set<string>();
        const orders: Array<{
          orderId: string;
          placedAt: string;
          status: string;
          paymentStatus: string;
          currency: string;
          pricingSnapshot: unknown;
        }> = [];

        while (true) {
          let page: { orderIds: Array<string>; nextCursor: string | null };
          try {
            page = z
              .strictObject({
                orderIds: z.array(idSchema).max(50),
                nextCursor: z.string().min(1).max(1024).nullable(),
              })
              .parse(
                await listAuthorizedAnalyticsOrders(config, {
                  ...staff,
                  cursor,
                  limit: 50,
                  placedAtFrom: range.startInclusive,
                  placedAtBefore: range.endExclusive,
                }),
              );
          } catch {
            throw new CmsError("Authorized coupon report discovery is unavailable.", "INTERNAL");
          }
          if (
            new Set(page.orderIds).size !== page.orderIds.length ||
            (page.nextCursor !== null &&
              (page.orderIds.length === 0 ||
                page.nextCursor === cursor ||
                seenCursors.has(page.nextCursor)))
          ) {
            throw new CmsError("Authorized coupon report discovery is unavailable.", "INTERNAL");
          }

          for (const orderId of page.orderIds) {
            if (seenOrderIds.has(orderId)) {
              throw new CmsError("Authorized coupon report discovery is unavailable.", "INTERNAL");
            }
            seenOrderIds.add(orderId);
            let result: Awaited<ReturnType<typeof readAuthorizedStoreOrderTaxForReport>>;
            try {
              result = await readAuthorizedStoreOrderTaxForReport({
                orderId,
                authorize: ({ transaction, orderId: authorizedOrderId }) =>
                  config.authorize({ ...staff, transaction, orderId: authorizedOrderId }),
              });
            } catch (error) {
              if (error instanceof CmsError && error.code === "NOT_FOUND") {
                continue;
              }
              throw error;
            }
            const placedAt = Date.parse(result.placedAt);
            if (
              !Number.isFinite(placedAt) ||
              placedAt < Date.parse(range.startInclusive) ||
              placedAt >= Date.parse(range.endExclusive)
            ) {
              throw new CmsError("Authorized coupon report discovery is unavailable.", "INTERNAL");
            }
            orders.push({
              orderId: result.summary.orderId,
              placedAt: result.placedAt,
              status: result.summary.status,
              paymentStatus: result.summary.paymentStatus,
              currency: result.summary.currency,
              pricingSnapshot: result.pricingSnapshot,
            });
          }

          if (page.nextCursor === null) {
            break;
          }
          seenCursors.add(page.nextCursor);
          cursor = page.nextCursor;
        }

        return buildCouponSalesReport({
          orders,
          startDate: data.startDate,
          endDate: data.endDate,
          timeZone,
          ...(data.search ? { search: data.search } : null),
          ...(data.couponCode ? { couponCode: data.couponCode } : null),
          ...(data.couponCodes ? { couponCodes: data.couponCodes } : null),
          ...(data.cursor ? { cursor: data.cursor } : null),
          limit: data.limit ?? 50,
          sortBy: data.sortBy ?? "amountDiscounted",
          direction: data.direction ?? "desc",
        });
      },
    }),
    defineOp({
      name: "tancommerceGetCustomerOrdersReport",
      method: "GET",
      access: "public",
      description:
        "Count host-authorized account and guest orders by store-local placement date without exposing customer identities.",
      input: orderReportInputSchema,
      async run(input, context) {
        const staff = requireStaffOrderAccess(context);
        const { startDate, endDate } = orderReportInputSchema.parse(input);
        const timeZone = await loadStoreTimeZone();
        const range = storeCalendarDateRange({ startDate, endDate, timeZone });
        if (!range) {
          throw new CmsError("The customer order report date range is invalid.", "BAD_REQUEST");
        }

        let cursor: string | undefined;
        const seenCursors = new Set<string>();
        const seenOrderIds = new Set<string>();
        const orders: Array<{
          orderId: string;
          placedAt: string;
          status: string;
          shopperKind: "account" | "guest" | null;
          customerEmail?: string;
        }> = [];

        while (true) {
          let page: { orderIds: Array<string>; nextCursor: string | null };
          try {
            page = z
              .strictObject({
                orderIds: z.array(idSchema).max(50),
                nextCursor: z.string().min(1).max(1024).nullable(),
              })
              .parse(
                await listAuthorizedAnalyticsOrders(config, {
                  ...staff,
                  cursor,
                  limit: 50,
                  placedAtFrom: range.startInclusive,
                  placedAtBefore: range.endExclusive,
                }),
              );
          } catch {
            throw new CmsError(
              "Authorized customer order report discovery is unavailable.",
              "INTERNAL",
            );
          }
          if (
            new Set(page.orderIds).size !== page.orderIds.length ||
            (page.nextCursor !== null &&
              (page.orderIds.length === 0 ||
                page.nextCursor === cursor ||
                seenCursors.has(page.nextCursor)))
          ) {
            throw new CmsError(
              "Authorized customer order report discovery is unavailable.",
              "INTERNAL",
            );
          }

          for (const orderId of page.orderIds) {
            if (seenOrderIds.has(orderId)) {
              throw new CmsError(
                "Authorized customer order report discovery is unavailable.",
                "INTERNAL",
              );
            }
            seenOrderIds.add(orderId);
            let result: Awaited<ReturnType<typeof readAuthorizedStoreOrderCustomerReport>>;
            try {
              result = await readAuthorizedStoreOrderCustomerReport({
                orderId,
                authorize: ({ transaction, orderId: authorizedOrderId }) =>
                  config.authorize({ ...staff, transaction, orderId: authorizedOrderId }),
              });
            } catch (error) {
              if (error instanceof CmsError && error.code === "NOT_FOUND") {
                continue;
              }
              throw error;
            }
            const placedAt = Date.parse(result.placedAt);
            if (
              !Number.isFinite(placedAt) ||
              placedAt < Date.parse(range.startInclusive) ||
              placedAt >= Date.parse(range.endExclusive)
            ) {
              throw new CmsError(
                "Authorized customer order report discovery is unavailable.",
                "INTERNAL",
              );
            }
            orders.push({
              orderId: result.summary.orderId,
              placedAt: result.placedAt,
              status: result.summary.status,
              shopperKind: result.shopperKind,
              ...(result.customerEmail ? { customerEmail: result.customerEmail } : null),
            });
          }

          if (page.nextCursor === null) {
            break;
          }
          seenCursors.add(page.nextCursor);
          cursor = page.nextCursor;
        }

        return buildCustomerOrdersReport({ orders, startDate, endDate, timeZone });
      },
    }),
    defineOp({
      name: "tancommerceGetCustomersReport",
      method: "GET",
      access: "public",
      description:
        "Return a staff-authorized, searchable and paginated customer report grouped by normalized order email and currency.",
      input: customerAnalyticsReportInputSchema,
      async run(input, context) {
        const staff = requireStaffOrderAccess(context);
        const {
          startDate,
          endDate,
          search,
          sortBy,
          direction,
          limit,
          cursor: pageCursor,
        } = customerAnalyticsReportInputSchema.parse(input);
        const timeZone = await loadStoreTimeZone();
        const range = storeCalendarDateRange({ startDate, endDate, timeZone });
        if (!range) {
          throw new CmsError("The customer analytics date range is invalid.", "BAD_REQUEST");
        }

        let cursor: string | undefined;
        const seenCursors = new Set<string>();
        const seenOrderIds = new Set<string>();
        const orders: Array<{
          orderId: string;
          placedAt: string;
          status: string;
          customerEmail?: string;
          amount: number;
          refundedAmount: number;
          currency: string;
        }> = [];

        while (true) {
          let page: { orderIds: Array<string>; nextCursor: string | null };
          try {
            page = z
              .strictObject({
                orderIds: z.array(idSchema).max(50),
                nextCursor: z.string().min(1).max(1024).nullable(),
              })
              .parse(
                await listAuthorizedAnalyticsOrders(config, {
                  ...staff,
                  cursor,
                  limit: 50,
                  placedAtFrom: range.startInclusive,
                  placedAtBefore: range.endExclusive,
                }),
              );
          } catch {
            throw new CmsError(
              "Authorized customer analytics discovery is unavailable.",
              "INTERNAL",
            );
          }
          if (
            new Set(page.orderIds).size !== page.orderIds.length ||
            (page.nextCursor !== null &&
              (page.orderIds.length === 0 ||
                page.nextCursor === cursor ||
                seenCursors.has(page.nextCursor)))
          ) {
            throw new CmsError(
              "Authorized customer analytics discovery is unavailable.",
              "INTERNAL",
            );
          }

          for (const orderId of page.orderIds) {
            if (seenOrderIds.has(orderId)) {
              throw new CmsError(
                "Authorized customer analytics discovery is unavailable.",
                "INTERNAL",
              );
            }
            seenOrderIds.add(orderId);
            let result: Awaited<ReturnType<typeof readAuthorizedStoreOrderCustomerReport>>;
            try {
              result = await readAuthorizedStoreOrderCustomerReport({
                orderId,
                authorize: ({ transaction, orderId: authorizedOrderId }) =>
                  config.authorize({ ...staff, transaction, orderId: authorizedOrderId }),
              });
            } catch (error) {
              if (error instanceof CmsError && error.code === "NOT_FOUND") {
                continue;
              }
              throw error;
            }
            const placedAt = Date.parse(result.placedAt);
            if (
              !Number.isFinite(placedAt) ||
              placedAt < Date.parse(range.startInclusive) ||
              placedAt >= Date.parse(range.endExclusive)
            ) {
              throw new CmsError(
                "Authorized customer analytics discovery is unavailable.",
                "INTERNAL",
              );
            }
            orders.push({
              orderId: result.summary.orderId,
              placedAt: result.placedAt,
              status: result.summary.status,
              ...(result.customerEmail ? { customerEmail: result.customerEmail } : null),
              amount: result.summary.amount,
              refundedAmount: result.summary.refundedAmount,
              currency: result.summary.currency,
            });
          }

          if (page.nextCursor === null) {
            break;
          }
          seenCursors.add(page.nextCursor);
          cursor = page.nextCursor;
        }

        return buildCustomerAnalyticsReport({
          orders,
          startDate,
          endDate,
          timeZone,
          search,
          sortBy,
          direction,
          limit,
          cursor: pageCursor,
        });
      },
    }),
    defineOp({
      name: "tancommerceExportProductSalesReportCsv",
      method: "GET",
      access: "public",
      description:
        "Export a bounded, staff-authorized product sales report as deterministic CSV without order or customer identifiers.",
      input: productSalesCsvInputSchema,
      run(input, context) {
        return exportProductSalesReportCsv(config, input, context);
      },
    }),
    ...productSalesCsvExportJobOperations(config, storeId ?? "tancommerce"),
    defineOp({
      name: "tancommerceExportCategorySalesReportCsv",
      method: "GET",
      access: "public",
      description:
        "Export a bounded, staff-authorized category sales report as deterministic CSV without order or customer identifiers.",
      input: categorySalesCsvInputSchema,
      run(input, context) {
        return exportCategorySalesReportCsv(config, input, context);
      },
    }),
    defineOp({
      name: "tancommerceSearchCategorySalesReportCategories",
      method: "GET",
      access: "public",
      description:
        "Search staff-readable product categories for the category sales comparison picker.",
      input: categorySalesComparisonPickerInputSchema,
      async run(input, context) {
        const staff = requireStaffOrderAccess(context);
        const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
        assertCollectionAccess(staff.session, productCategoryCollection.name, "read");
        const data = categorySalesComparisonPickerInputSchema.parse(input);
        try {
          const [page, selectedRows] = await Promise.all([
            listAs(context.access, {
              collection: productCategoryCollection.name,
              ...(data.search ? { where: { name: { contains: data.search } } } : null),
              sort: { field: "name", dir: "asc" },
              limit: 50,
              ...(data.cursor ? { cursor: data.cursor } : null),
            }),
            data.selectedCategoryIds?.length
              ? Promise.all(
                  data.selectedCategoryIds.map((id) =>
                    getAs(context.access, {
                      collection: productCategoryCollection.name,
                      id,
                      populate: false,
                    }),
                  ),
                )
              : Promise.resolve([]),
          ]);
          const categorySchema = z.object({ name: z.string().trim().min(1).max(500) });
          const toOption = (row: { id: string; doc: unknown }) => {
            const category = categorySchema.safeParse(row.doc);
            if (!category.success) {
              throw new Error("A product category is malformed.");
            }
            return { id: row.id, name: category.data.name };
          };
          const items = page.items.map(toOption);
          const selected = selectedRows.flatMap((row) => (row ? [toOption(row)] : []));
          const selectedIds = new Set(selected.map(({ id }) => id));
          return {
            items,
            selected,
            missingSelectedIds: (data.selectedCategoryIds ?? []).filter(
              (id) => !selectedIds.has(id),
            ),
            nextCursor: page.nextCursor ?? null,
          };
        } catch (error) {
          if (
            error instanceof CmsError &&
            (error.code === "BAD_REQUEST" || error.code === "FORBIDDEN")
          ) {
            throw error;
          }
          throw new CmsError("Category comparison options are unavailable.", "INTERNAL");
        }
      },
    }),
    defineOp({
      name: "tancommerceSearchProductSalesReportProducts",
      method: "GET",
      access: "public",
      description: "Search staff-readable products for the product sales comparison picker.",
      input: productSalesComparisonPickerInputSchema,
      async run(input, context) {
        const staff = requireStaffOrderAccess(context);
        const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
        assertCollectionAccess(staff.session, productCollection.name, "read");
        const data = productSalesComparisonPickerInputSchema.parse(input);
        try {
          const [page, selectedRows] = await Promise.all([
            listAs(context.access, {
              collection: productCollection.name,
              ...(data.search ? { where: { title: { contains: data.search } } } : null),
              sort: { field: "title", dir: "asc" },
              limit: 50,
              ...(data.cursor ? { cursor: data.cursor } : null),
            }),
            data.selectedProductIds?.length
              ? Promise.all(
                  data.selectedProductIds.map((id) =>
                    getAs(context.access, {
                      collection: productCollection.name,
                      id,
                      populate: false,
                    }),
                  ),
                )
              : Promise.resolve([]),
          ]);
          const productSchema = z.object({ title: z.string().trim().min(1).max(500) });
          const toOption = (row: { id: string; doc: unknown }) => {
            const product = productSchema.safeParse(row.doc);
            if (!product.success) {
              throw new Error("A product is malformed.");
            }
            return { id: row.id, name: product.data.title };
          };
          const items = page.items.map(toOption);
          const selected = selectedRows.flatMap((row) => (row ? [toOption(row)] : []));
          const selectedIds = new Set(selected.map(({ id }) => id));
          return {
            items,
            selected,
            missingSelectedIds: (data.selectedProductIds ?? []).filter(
              (id) => !selectedIds.has(id),
            ),
            nextCursor: page.nextCursor ?? null,
          };
        } catch (error) {
          if (
            error instanceof CmsError &&
            (error.code === "BAD_REQUEST" || error.code === "FORBIDDEN")
          ) {
            throw error;
          }
          throw new CmsError("Product comparison options are unavailable.", "INTERNAL");
        }
      },
    }),
    ...(storeId
      ? [
          defineOp({
            name: "tancommerceGetDownloadReport",
            method: "GET",
            access: "public",
            description:
              "Summarize recorded private download authorizations by store-local date for staff.",
            input: downloadReportInputSchema,
            async run(input, context) {
              const staff = requireStaffDownloadReportAccess(context);
              const {
                startDate,
                endDate,
                orderId,
                orderNumber,
                customerEmailSearch,
                productSearch,
                filterMatch,
                sortBy,
                direction,
                cursor,
                limit,
              } = downloadReportInputSchema.parse(input);
              const resolvedFilterMatch = filterMatch ?? "all";
              const resolvedSortBy = sortBy ?? "date";
              const resolvedDirection = direction ?? "desc";
              const { events, timeZone } = await readStoreDownloadReportEvents(
                storeId,
                startDate,
                endDate,
                orderId,
                orderNumber,
                customerEmailSearch,
                productSearch,
                resolvedFilterMatch,
                resolvedSortBy,
                staff.session,
              );
              return buildDownloadReport({
                events,
                startDate,
                endDate,
                timeZone,
                orderId,
                orderNumber,
                customerEmailSearch,
                productSearch,
                filterMatch: resolvedFilterMatch,
                sortBy: resolvedSortBy,
                direction: resolvedDirection,
                cursor,
                limit,
              });
            },
          }),
          defineOp({
            name: "tancommerceExportDownloadReportCsv",
            method: "GET",
            access: "public",
            description:
              "Export every matching private download authorization as bounded, staff-authorized CSV.",
            input: downloadReportCsvInputSchema,
            async run(input, context) {
              return exportDownloadReportCsvForStore(storeId, input, context);
            },
          }),
        ]
      : []),
    defineOp({
      name: "tancommerceGetRefundActivityReport",
      method: "GET",
      access: "public",
      description:
        "Summarize recorded single-store refund ledger entries by their store-local creation date for authorized staff.",
      input: orderReportInputSchema,
      async run(input, context) {
        const staff = requireStaffOrderAccess(context);
        const { startDate, endDate } = orderReportInputSchema.parse(input);
        const timeZone = await loadStoreTimeZone();
        if (!storeCalendarDateRange({ startDate, endDate, timeZone })) {
          throw new CmsError("The refund activity report date range is invalid.", "BAD_REQUEST");
        }

        let cursor: string | undefined;
        const seenCursors = new Set<string>();
        const seenOrderIds = new Set<string>();
        const refundReport = createRefundActivityReportAccumulator({
          startDate,
          endDate,
          timeZone,
        });
        let ordersScanned = 0;
        let marketplaceOrdersExcluded = 0;

        while (true) {
          let page: { orderIds: Array<string>; nextCursor: string | null };
          try {
            page = z
              .strictObject({
                orderIds: z.array(idSchema).max(50),
                nextCursor: z.string().min(1).max(1024).nullable(),
              })
              .parse(
                await listAuthorizedAnalyticsOrders(config, {
                  ...staff,
                  cursor,
                  limit: 50,
                }),
              );
          } catch {
            throw new CmsError("Authorized refund report discovery is unavailable.", "INTERNAL");
          }
          if (
            new Set(page.orderIds).size !== page.orderIds.length ||
            (page.nextCursor !== null &&
              (page.orderIds.length === 0 ||
                page.nextCursor === cursor ||
                seenCursors.has(page.nextCursor)))
          ) {
            throw new CmsError("Authorized refund report discovery is unavailable.", "INTERNAL");
          }

          for (const orderId of page.orderIds) {
            if (seenOrderIds.has(orderId)) {
              throw new CmsError("Authorized refund report discovery is unavailable.", "INTERNAL");
            }
            seenOrderIds.add(orderId);
            let result: Awaited<ReturnType<typeof readAuthorizedStoreOrderRefundActivity>>;
            try {
              result = await readAuthorizedStoreOrderRefundActivity({
                orderId,
                authorize: ({ transaction, orderId: authorizedOrderId }) =>
                  config.authorize({ ...staff, transaction, orderId: authorizedOrderId }),
              });
            } catch (error) {
              if (error instanceof CmsError && error.code === "NOT_FOUND") {
                continue;
              }
              throw error;
            }
            ordersScanned += 1;
            if (!Number.isSafeInteger(ordersScanned)) {
              throw new CmsError("Refund report totals exceed supported bounds.", "CONFLICT");
            }
            if (result.isMarketplace) {
              marketplaceOrdersExcluded += 1;
              if (!Number.isSafeInteger(marketplaceOrdersExcluded)) {
                throw new CmsError("Refund report totals exceed supported bounds.", "CONFLICT");
              }
              continue;
            }

            const emptyLedger =
              result.refundLedger === undefined ||
              result.refundLedger === null ||
              z.strictObject({}).safeParse(result.refundLedger).success;
            const parsedLedger = orderRefundLedgerSchema.safeParse(
              emptyLedger ? { orderId, entries: [] } : result.refundLedger,
            );
            if (!parsedLedger.success || parsedLedger.data.orderId !== orderId) {
              throw new CmsError("The stored refund ledger is inconsistent.", "CONFLICT");
            }
            let recordedAmount = 0n;
            for (const entry of parsedLedger.data.entries) {
              if (entry.currency !== result.summary.currency) {
                throw new CmsError("The stored refund currency is inconsistent.", "CONFLICT");
              }
              if (entry.status === "recorded") {
                recordedAmount += BigInt(entry.amount);
              }
              refundReport.addRefund({
                orderId,
                requestId: entry.requestId,
                createdAt: entry.createdAt,
                status: entry.status,
                amount: entry.amount,
                currency: entry.currency,
              });
            }
            if (
              recordedAmount !== BigInt(result.summary.refundedAmount) ||
              recordedAmount > BigInt(Number.MAX_SAFE_INTEGER)
            ) {
              throw new CmsError("The stored refund total is inconsistent.", "CONFLICT");
            }
          }

          if (page.nextCursor === null) {
            break;
          }
          seenCursors.add(page.nextCursor);
          cursor = page.nextCursor;
        }

        return {
          scope: "single_store_refund_ledger" as const,
          ordersScanned,
          marketplaceOrdersExcluded,
          ...refundReport.finish(),
        };
      },
    }),
    defineOp({
      name: "tancommerceUpdateAdminOrderReference",
      method: "POST",
      access: "public",
      description: "Update the merchant reference on an authorized order.",
      input: orderReferenceInput,
      async run(input, context) {
        const staff = requireStaffOrderFulfillmentAccess(context);
        if (
          !STAFF_ROLES.some((role) => role === staff.session.role) ||
          !staff.session.permissions.includes("content.write") ||
          !staff.session.user?.id
        ) {
          throw new CmsError("Order editing requires CMS staff write permission.", "FORBIDDEN");
        }
        return updateAuthorizedOrderReference({
          input,
          actorId: staff.session.user.id,
          authorize: ({ transaction, orderId }) =>
            config.authorize({ ...staff, transaction, orderId }),
        });
      },
    }),
    defineOp({
      name: "tancommerceExportAdminOrderSummaries",
      method: "POST",
      access: "public",
      description: "Export up to 50 individually authorized order summaries as CSV.",
      input: z.strictObject({
        orderIds: z
          .array(idSchema)
          .min(1)
          .max(50)
          .refine((ids) => new Set(ids).size === ids.length),
      }),
      async run(input, context) {
        const staff = requireStaffOrderAccess(context);
        const summaries = [];
        for (const orderId of input.orderIds) {
          const detail = await readAuthorizedStoreOrder({
            orderId,
            authorize: ({ transaction, orderId: authorizedOrderId }) =>
              config.authorize({ ...staff, transaction, orderId: authorizedOrderId }),
          });
          summaries.push(storeOrderSummary(detail));
        }
        return { csv: serializeOrderSummariesCsv(summaries), count: summaries.length };
      },
    }),
    defineOp({
      name: "tancommerceExportAdminOrderLines",
      method: "POST",
      access: "public",
      description: "Export lines from up to 50 individually authorized orders as CSV.",
      input: z.strictObject({
        orderIds: z
          .array(idSchema)
          .min(1)
          .max(50)
          .refine((ids) => new Set(ids).size === ids.length),
      }),
      async run(input, context) {
        const staff = requireStaffOrderAccess(context);
        const orders = [];
        let rowCount = 0;
        for (const orderId of input.orderIds) {
          const order = await readAuthorizedStoreOrder({
            orderId,
            authorize: ({ transaction, orderId: authorizedOrderId }) =>
              config.authorize({ ...staff, transaction, orderId: authorizedOrderId }),
          });
          rowCount += Math.max(1, order.items.length);
          if (rowCount > 5000) {
            throw new CmsError(
              "The order line export exceeds the supported row limit.",
              "BAD_REQUEST",
            );
          }
          orders.push(order);
        }
        return { csv: serializeOrderLinesCsv(orders), count: orders.length, rowCount };
      },
    }),
    defineOp({
      name: "tancommerceBulkFulfillAdminOrders",
      method: "POST",
      access: "public",
      description: "Fulfill up to 25 individually authorized single-store orders.",
      input: bulkOrderFulfillmentInput,
      async run(input, context) {
        const staff = requireStaffOrderFulfillmentAccess(context);
        return runBulkOrderFulfillment(bulkOrderFulfillmentInput.parse(input), (orderId) =>
          markAuthorizedStoreOrderFulfilled({
            orderId,
            authorize: ({ transaction, orderId: authorizedOrderId }) =>
              config.authorize({ ...staff, transaction, orderId: authorizedOrderId }),
          }),
        );
      },
    }),
    defineOp({
      name: "tancommerceListAdminDownloadGrants",
      method: "GET",
      access: "public",
      description: "List download permissions for an authorized store order.",
      input: readInputSchema,
      async run(input, context) {
        const staff = requireStaffDownloadReportAccess(context);
        const { orderId } = readInputSchema.parse(input);
        if (!storeId) {
          throw new CmsError("Store download access is not configured.", "NOT_CONFIGURED");
        }
        return listAuthorizedAdminDownloadGrants({
          storeId,
          orderId,
          authorize: ({ transaction, orderId: authorizedOrderId }) =>
            config.authorize({ ...staff, transaction, orderId: authorizedOrderId }),
        });
      },
    }),
    defineOp({
      name: "tancommerceBulkRegenerateAdminDownloadPermissions",
      method: "POST",
      access: "public",
      description:
        "Replace current download permissions for up to 25 individually authorized orders.",
      input: bulkDownloadRegenerationInput,
      async run(input, context) {
        const staff = requireStaffDownloadAccess(context);
        if (!storeId || !staff.session.user?.id) {
          throw new CmsError("Store download access is not configured.", "NOT_CONFIGURED");
        }
        const staffId = staff.session.user.id;
        return runBulkDownloadRegeneration(input, (orderId) =>
          regenerateAuthorizedAdminDownloadPermissions({
            orderId,
            storeId,
            staffId,
            confirmReplace: true,
            authorize: ({ transaction, orderId }) =>
              config.authorize({ ...staff, transaction, orderId }),
          }),
        );
      },
    }),
    defineOp({
      name: "tancommerceRegenerateAdminDownloadPermissions",
      method: "POST",
      access: "public",
      description: "Replace an eligible order's download permissions with current product files.",
      input: z.strictObject({ orderId: idSchema, confirmReplace: z.literal(true) }),
      async run(input, context) {
        const staff = requireStaffDownloadAccess(context);
        if (!storeId || !staff.session.user?.id) {
          throw new CmsError("Store download access is not configured.", "NOT_CONFIGURED");
        }
        return regenerateAuthorizedAdminDownloadPermissions({
          ...input,
          storeId,
          staffId: staff.session.user.id,
          authorize: ({ transaction, orderId }) =>
            config.authorize({ ...staff, transaction, orderId }),
        });
      },
    }),
    defineOp({
      name: "tancommerceSetAdminDownloadAccess",
      method: "POST",
      access: "public",
      description: "Revoke or restore a download permission on an authorized store order.",
      input: z.strictObject({
        orderId: idSchema,
        grantId: z.string().regex(/^download-[a-f0-9]{64}$/),
        expectedRevision: z.int().positive(),
        revoked: z.boolean(),
      }),
      async run(input, context) {
        const staff = requireStaffDownloadAccess(context);
        const data = z
          .object({
            orderId: idSchema,
            grantId: z.string().regex(/^download-[a-f0-9]{64}$/),
            expectedRevision: z.int().positive(),
            revoked: z.boolean(),
          })
          .parse(input);
        if (!storeId || !staff.session.user?.id) {
          throw new CmsError("Store download access is not configured.", "NOT_CONFIGURED");
        }
        return setAuthorizedAdminDownloadAccess({
          ...data,
          storeId,
          staffId: staff.session.user.id,

          authorize: ({ transaction, orderId }) =>
            config.authorize({ ...staff, transaction, orderId }),
        });
      },
    }),
    defineOp({
      name: "tancommerceVoidAdminOrderFulfillment",
      method: "POST",
      access: "public",
      description: "Void an authorized local fulfillment record.",
      input: voidOrderFulfillmentInput,
      async run(input, context) {
        const staff = requireStaffOrderFulfillmentAccess(context);
        return voidAuthorizedOrderFulfillment({
          input,
          actorId: staff.session.user!.id,
          authorize: ({ transaction, orderId }) =>
            config.authorize({ ...staff, transaction, orderId }),
        });
      },
    }),
    defineOp({
      name: "tancommerceRecordAdminOrderFulfillment",
      method: "POST",
      access: "public",
      description: "Record an authorized single-store order fulfillment.",
      input: recordOrderFulfillmentInput,
      async run(input, context) {
        const staff = requireStaffOrderFulfillmentAccess(context);
        return recordAuthorizedOrderFulfillment({
          input,
          actorId: staff.session.user!.id,

          authorize: ({ transaction, orderId }) =>
            config.authorize({ ...staff, transaction, orderId }),
        });
      },
    }),
    defineOp({
      name: "tancommerceGetOrderProfitReport",
      method: "GET",
      access: "public",
      description: "Summarize private saved product costs and net sales for authorized orders.",
      input: orderReportInputSchema,
      async run(input, context) {
        const staff = requireStaffOrderAccess(context);
        const { startDate, endDate } = orderReportInputSchema.parse(input);
        const timeZone = await loadStoreTimeZone();
        const range = storeCalendarDateRange({ startDate, endDate, timeZone });
        if (!range) {
          throw new CmsError("The profit report date range is invalid.", "BAD_REQUEST");
        }
        let cursor: string | undefined;
        const seenCursors = new Set<string>();
        const seenOrderIds = new Set<string>();
        const orders: Array<Parameters<typeof buildOrderProfitReport>[0]["orders"][number]> = [];
        while (true) {
          let page: { orderIds: Array<string>; nextCursor: string | null };
          try {
            page = z
              .strictObject({
                orderIds: z.array(idSchema).max(50),
                nextCursor: z.string().min(1).max(1024).nullable(),
              })
              .parse(
                await listAuthorizedAnalyticsOrders(config, {
                  ...staff,
                  cursor,
                  limit: 50,
                  placedAtFrom: range.startInclusive,
                  placedAtBefore: range.endExclusive,
                }),
              );
          } catch {
            throw new CmsError("Authorized profit report discovery is unavailable.", "INTERNAL");
          }
          if (
            new Set(page.orderIds).size !== page.orderIds.length ||
            (page.nextCursor !== null &&
              (!page.orderIds.length ||
                page.nextCursor === cursor ||
                seenCursors.has(page.nextCursor)))
          ) {
            throw new CmsError("Authorized profit report discovery is unavailable.", "INTERNAL");
          }
          for (const orderId of page.orderIds) {
            if (seenOrderIds.has(orderId)) {
              throw new CmsError("Authorized profit report discovery is unavailable.", "INTERNAL");
            }
            seenOrderIds.add(orderId);
            let result: Awaited<ReturnType<typeof readAuthorizedStoreOrderProductSalesForReport>>;
            try {
              result = await readAuthorizedStoreOrderProductSalesForReport({
                orderId,
                authorize: ({ transaction, orderId: authorizedOrderId }) =>
                  config.authorize({ ...staff, transaction, orderId: authorizedOrderId }),
              });
            } catch (error) {
              if (error instanceof CmsError && error.code === "NOT_FOUND") {
                continue;
              }
              throw error;
            }
            const placedAt = Date.parse(result.placedAt);
            if (
              !Number.isFinite(placedAt) ||
              placedAt < Date.parse(range.startInclusive) ||
              placedAt >= Date.parse(range.endExclusive)
            ) {
              throw new CmsError("Authorized profit report discovery is unavailable.", "INTERNAL");
            }
            orders.push({
              ...result.summary,
              placedAt: result.placedAt,
              items: result.items,
              pricingSnapshot: result.pricingSnapshot,
              refundLedger: result.refundLedger,
              marketplaceRefundedAmount: result.marketplaceRefundedAmount,
            });
          }
          if (page.nextCursor === null) {
            break;
          }
          seenCursors.add(page.nextCursor);
          cursor = page.nextCursor;
        }
        return buildOrderProfitReport({ orders, startDate, endDate, timeZone });
      },
    }),
    defineOp({
      name: "tancommerceGetRevenueReport",
      method: "GET",
      access: "public",
      description:
        "Summarize saved sales, coupon, tax, shipping, and refund snapshots by currency, optionally segmented by coupon or eligible product orders.",
      input: revenueReportInputSchema,
      async run(input, context) {
        const staff = requireStaffOrderAccess(context);
        const { startDate, endDate, interval, dateType, segmentBy } =
          revenueReportInputSchema.parse(input);
        const timeZone = await loadStoreTimeZone();
        const weekStartsOn = interval === "week" ? await loadStoreWeekStartsOn() : 1;
        const range = storeCalendarDateRange({ startDate, endDate, timeZone });
        if (!range) {
          throw new CmsError("The revenue report date range is invalid.", "BAD_REQUEST");
        }
        const endInclusive = new Date(Date.parse(range.endExclusive) - 1).toISOString();
        const seenOrderIds = new Set<string>();
        const orders: Array<RevenueReportOrder> = [];
        for (const refundActivity of [false, true]) {
          let cursor: string | undefined;
          const seenCursors = new Set<string>();
          const seenPassOrderIds = new Set<string>();
          while (true) {
            let page: { orderIds: Array<string>; nextCursor: string | null };
            try {
              page = z
                .strictObject({
                  orderIds: z.array(idSchema).max(50),
                  nextCursor: z.string().min(1).max(1024).nullable(),
                })
                .parse(
                  await listAuthorizedAnalyticsOrders(config, {
                    ...staff,
                    cursor,
                    limit: 50,
                    ...(refundActivity
                      ? { refundActivity: true }
                      : dateType === "paid"
                        ? { paymentWindow: { from: range.startInclusive, through: endInclusive } }
                        : dateType === "completed"
                          ? {
                              completedWindow: {
                                from: range.startInclusive,
                                through: endInclusive,
                              },
                            }
                          : {
                              placedAtFrom: range.startInclusive,
                              placedAtBefore: range.endExclusive,
                            }),
                  }),
                );
            } catch {
              throw new CmsError("Authorized revenue report discovery is unavailable.", "INTERNAL");
            }
            if (
              new Set(page.orderIds).size !== page.orderIds.length ||
              page.orderIds.some((orderId) => seenPassOrderIds.has(orderId)) ||
              (page.nextCursor !== null &&
                (!page.orderIds.length ||
                  page.nextCursor === cursor ||
                  seenCursors.has(page.nextCursor)))
            ) {
              throw new CmsError("Authorized revenue report discovery is unavailable.", "INTERNAL");
            }
            for (const orderId of page.orderIds) {
              seenPassOrderIds.add(orderId);
              if (seenOrderIds.has(orderId)) {
                continue;
              }
              seenOrderIds.add(orderId);
              let result: Awaited<ReturnType<typeof readAuthorizedStoreOrderProductSalesForReport>>;
              try {
                result = await readAuthorizedStoreOrderProductSalesForReport({
                  orderId,
                  authorize: ({ transaction, orderId: authorizedOrderId }) =>
                    config.authorize({ ...staff, transaction, orderId: authorizedOrderId }),
                });
              } catch (error) {
                if (error instanceof CmsError && error.code === "NOT_FOUND") {
                  continue;
                }
                throw error;
              }
              const dateValue =
                dateType === "paid"
                  ? (result.paidAt ?? result.placedAt)
                  : dateType === "completed"
                    ? result.completedAt
                    : result.placedAt;
              if (!refundActivity) {
                if (!dateValue) {
                  continue;
                }
                const reportAt = Date.parse(dateValue);
                if (
                  !Number.isFinite(reportAt) ||
                  reportAt < Date.parse(range.startInclusive) ||
                  reportAt >= Date.parse(range.endExclusive)
                ) {
                  throw new CmsError(
                    "Authorized revenue report discovery is unavailable.",
                    "INTERNAL",
                  );
                }
              }
              orders.push({
                orderId: result.summary.orderId,
                placedAt: result.placedAt,
                ...(result.paidAt ? { paidAt: result.paidAt } : null),
                ...(result.completedAt ? { completedAt: result.completedAt } : null),
                status: result.summary.status,
                paymentStatus: result.summary.paymentStatus,
                currency: result.summary.currency,
                refundedAmount: result.summary.refundedAmount,
                items: result.items,
                pricingSnapshot: result.pricingSnapshot,
                refundLedger: result.refundLedger,
                marketplaceRefundedAmount: result.marketplaceRefundedAmount,
              });
            }
            if (page.nextCursor === null) {
              break;
            }
            seenCursors.add(page.nextCursor);
            cursor = page.nextCursor;
          }
        }
        return buildRevenueReport({
          orders,
          startDate,
          endDate,
          timeZone,
          interval,
          weekStartsOn,
          dateType,
          ...(segmentBy ? { segmentBy } : null),
        });
      },
    }),
    defineOp({
      name: "tancommerceGetAdminOrderMigrationEvidence",
      method: "GET",
      access: "public",
      description: "Read financial evidence for one host-authorized order migration comparison.",
      input: readInputSchema,
      async run(input, context) {
        const staff = requireStaffOrderAccess(context);
        const { orderId } = readInputSchema.parse(input);
        return readAuthorizedStoreOrderMigrationEvidence({
          orderId,
          authorize: ({ transaction, orderId: authorizedOrderId }) =>
            config.authorize({ ...staff, transaction, orderId: authorizedOrderId }),
        });
      },
    }),
    defineOp({
      name: "tancommerceBulkSendAdminOrderDetails",
      method: "POST",
      access: "public",
      description: "Queue order details for up to 25 individually authorized orders.",
      input: bulkOrderDetailsInput,
      async run(input, context) {
        const staff = requireStaffOrderNoteAccess(context);
        const authorId = staff.session.user?.id;
        if (!storeId || !authorId) {
          throw new CmsError("Order email delivery is not configured.", "NOT_CONFIGURED");
        }
        return runBulkOrderDetails(input, ({ orderId, requestId }) =>
          queueAuthorizedOrderDetailsEmail({
            orderId,
            requestId,
            storeId,
            authorId,
            authorize: ({ transaction, orderId: authorizedOrderId }) =>
              config.authorize({ ...staff, transaction, orderId: authorizedOrderId }),
          }),
        );
      },
    }),
    defineOp({
      name: "tancommerceSendAdminOrderDetails",
      method: "POST",
      access: "public",
      description: "Queue a copy of confirmed order details to the recorded customer email.",
      input: z.strictObject({
        orderId: idSchema,
        requestId: z.uuid(),
        confirmSend: z.literal(true),
      }),
      async run(input, context) {
        const staff = requireStaffOrderNoteAccess(context);
        if (!storeId || !staff.session.user?.id) {
          throw new CmsError("Order email delivery is not configured.", "NOT_CONFIGURED");
        }
        return queueAuthorizedOrderDetailsEmail({
          orderId: input.orderId,
          requestId: input.requestId,
          storeId,
          authorId: staff.session.user.id,
          authorize: ({ transaction, orderId }) =>
            config.authorize({ ...staff, transaction, orderId }),
        });
      },
    }),
    defineOp({
      name: "tancommerceGetOrderRevenueSnapshot",
      method: "GET",
      access: "public",
      description: "Read net paid order totals over the last seven and thirty days by currency.",
      input: z.strictObject({}),
      async run(_input, context) {
        const staff = requireStaffOrderAccess(context);
        if (!STAFF_ROLES.some((role) => role === staff.session.role)) {
          throw new CmsError("Staff revenue access is required.", "FORBIDDEN");
        }
        const now = Date.now();
        const sevenAgo = now - 7 * 86_400_000;
        const thirtyAgo = now - 30 * 86_400_000;
        const paymentWindow = {
          from: new Date(thirtyAgo).toISOString(),
          through: new Date(now).toISOString(),
        };
        const seenIds = new Set<string>();
        const seenCursors = new Set<string>();
        const totals = new Map<string, { sevenDay: bigint; thirtyDay: bigint }>();
        let cursor: string | undefined;
        while (true) {
          const page = z
            .strictObject({
              orderIds: z.array(idSchema).max(50),
              nextCursor: z.string().min(1).max(1024).nullable(),
            })
            .safeParse(
              await listAuthorizedAnalyticsOrders(config, {
                ...staff,
                cursor,
                limit: 50,
                paymentWindow,
              }),
            );
          if (
            !page.success ||
            (page.data.nextCursor !== null &&
              (!page.data.orderIds.length || seenCursors.has(page.data.nextCursor)))
          ) {
            throw new CmsError("Authorized revenue discovery is unavailable.", "INTERNAL");
          }
          for (const orderId of page.data.orderIds) {
            if (seenIds.has(orderId)) {
              throw new CmsError("Authorized revenue discovery repeated an order.", "INTERNAL");
            }
            seenIds.add(orderId);
            let order: Awaited<ReturnType<typeof readAuthorizedStoreOrderForRevenue>>;
            try {
              order = await readAuthorizedStoreOrderForRevenue({
                orderId,
                authorize: ({ transaction, orderId: authorizedOrderId }) =>
                  config.authorize({ ...staff, transaction, orderId: authorizedOrderId }),
              });
            } catch (error) {
              if (error instanceof CmsError && error.code === "NOT_FOUND") {
                continue;
              }
              throw error;
            }
            const { paymentStatus, amount, refundedAmount, currency } = order.summary;
            if (
              !["paid", "partially_refunded", "refunded"].includes(paymentStatus) ||
              !order.paymentTime
            ) {
              continue;
            }
            const timestamp = Date.parse(order.paymentTime);
            if (timestamp < thirtyAgo || timestamp > now) {
              continue;
            }
            if (refundedAmount > amount) {
              throw new CmsError("Order refund totals exceed the order amount.", "CONFLICT");
            }
            const net = BigInt(amount) - BigInt(refundedAmount);
            const total = totals.get(currency) ?? { sevenDay: 0n, thirtyDay: 0n };
            total.thirtyDay += net;
            if (timestamp >= sevenAgo) {
              total.sevenDay += net;
            }
            totals.set(currency, total);
          }
          if (page.data.nextCursor === null) {
            break;
          }
          cursor = page.data.nextCursor;
          seenCursors.add(cursor);
        }
        return {
          byCurrency: [...totals]
            .toSorted(([left], [right]) => left.localeCompare(right))
            .map(([currency, { sevenDay, thirtyDay }]) => {
              if (thirtyDay > BigInt(Number.MAX_SAFE_INTEGER)) {
                throw new CmsError("Order revenue exceeds supported bounds.", "CONFLICT");
              }
              return { currency, sevenDay: Number(sevenDay), thirtyDay: Number(thirtyDay) };
            }),
        };
      },
    }),
  ] as const;
}
