import { CmsError, defineOp } from "@tanstack/cms-core";
import { getAs, getStorage, listAs } from "@tanstack/cms-core/server";
import type { CmsOpContext } from "@tanstack/cms-core";
import { z } from "zod";
import type { OrderAdministrationConfig, OrderStatus } from "./types.ts";
import { STAFF_ROLES } from "./access.ts";
import {
  markAuthorizedStoreOrderFulfilled,
  readAuthorizedStoreOrder,
  readAuthorizedStoreOrderCustomerReport,
  readAuthorizedStoreOrderForReport,
  readAuthorizedStoreOrderProductSalesForReport,
  readAuthorizedStoreOrderRefundActivity,
  readAuthorizedStoreOrderTaxForReport,
  storeOrderSummary,
} from "./order-administration.ts";
import { buildOrderTaxReport } from "./tax-report.ts";
import { buildCouponSalesReport } from "./coupon-sales-report.ts";
import { buildCustomerOrdersReport } from "./customer-orders-report.ts";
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
} from "./collections/index.ts";
import {
  addAuthorizedStoreCustomerOrderNote,
  addAuthorizedStoreOrderNote,
  listAuthorizedStoreCustomerOrderNotes,
  listAuthorizedStoreOrderNotes,
} from "./order-notes.ts";
import { orderRefundLedgerSchema } from "./order-refund-ops.ts";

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
const listInputSchema = z.strictObject({
  status: statusSchema.optional(),
  search: z.string().trim().min(1).max(100).optional(),
  cursor: z.string().min(1).max(1024).optional(),
  limit: z.int().min(1).max(50).optional(),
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
    categoryIds: z.array(idSchema).min(1).max(20).optional(),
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
  .refine(
    ({ groupBy, sortBy }) =>
      !(groupBy === "product" && sortBy === "sku") &&
      !(groupBy !== "product" && sortBy === "variationsSold"),
    {
      message: "The selected product report sort field is not available for this row type.",
      path: ["sortBy"],
    },
  )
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
    categoryIds: z.array(idSchema).min(1).max(20).optional(),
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
  .refine(
    ({ groupBy, sortBy }) =>
      !(groupBy === "product" && sortBy === "sku") &&
      !(groupBy !== "product" && sortBy === "variationsSold"),
    {
      message: "The selected product sales CSV sort field is not available for this row type.",
      path: ["sortBy"],
    },
  );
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
          await config.listAuthorizedOrders({
            ...staff,
            cursor,
            limit: 50,
            placedAtFrom: range.startInclusive,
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
      if (
        !Number.isFinite(placedAt) ||
        placedAt < Date.parse(range.startInclusive) ||
        placedAt >= Date.parse(range.endExclusive)
      ) {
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
  const productItems = (report.productItems ?? []).map((item) => ({
    ...item,
    productTitle: item.productId
      ? (productDetails.get(item.productId)?.title ?? "Archived product")
      : "Unlinked variants",
    ...(!includeAllItems ? { categories: categoriesForProduct(item.productId) } : null),
  }));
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
          return ("sku" in left ? (left.sku ?? "") : "").localeCompare(
            "sku" in right ? (right.sku ?? "") : "",
          );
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
            return 0;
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
                search: data.search,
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
          { orderTotalAmount: bigint; recordedRefundAmount: bigint }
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
                await config.listAuthorizedOrders({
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
              if (result.summary.refundedAmount > result.summary.amount) {
                throw new CmsError("Order refund totals exceed the order amount.", "CONFLICT");
              }
              const money = orderMoneyByCurrency.get(result.summary.currency) ?? {
                orderTotalAmount: 0n,
                recordedRefundAmount: 0n,
              };
              money.orderTotalAmount += BigInt(result.summary.amount);
              money.recordedRefundAmount += BigInt(result.summary.refundedAmount);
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
              if (
                money.orderTotalAmount > BigInt(Number.MAX_SAFE_INTEGER) ||
                money.recordedRefundAmount > BigInt(Number.MAX_SAFE_INTEGER) ||
                netAfterRecordedRefunds < 0n ||
                netAfterRecordedRefunds > BigInt(Number.MAX_SAFE_INTEGER)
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
        "Summarize original saved order taxes by store-local placement date and rate for host-authorized orders.",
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
        const orders: Array<{
          placedAt: string;
          currency: string;
          status: string;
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
                await config.listAuthorizedOrders({
                  ...staff,
                  cursor,
                  limit: 50,
                  placedAtFrom: range.startInclusive,
                  placedAtBefore: range.endExclusive,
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
            if (
              !Number.isFinite(placedAt) ||
              placedAt < Date.parse(range.startInclusive) ||
              placedAt >= Date.parse(range.endExclusive)
            ) {
              throw new CmsError("Authorized tax report discovery is unavailable.", "INTERNAL");
            }
            orders.push({
              placedAt: result.placedAt,
              currency: result.summary.currency,
              status: result.summary.status,
              pricingSnapshot: result.pricingSnapshot,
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
                await config.listAuthorizedOrders({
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
                await config.listAuthorizedOrders({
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
      name: "tancommerceExportProductSalesReportCsv",
      method: "GET",
      access: "public",
      description:
        "Export a bounded, staff-authorized product sales report as deterministic CSV without order or customer identifiers.",
      input: productSalesCsvInputSchema,
      async run(input, context) {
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
        const direction =
          data.direction ??
          (sortBy === "product" || (groupBy === "variant" && sortBy === "sku") ? "asc" : "desc");

        if (groupBy === "product") {
          if (sortBy === "sku") {
            throw new CmsError("The product sales CSV sort field is unavailable.", "BAD_REQUEST");
          }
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
      },
    }),
    defineOp({
      name: "tancommerceExportCategorySalesReportCsv",
      method: "GET",
      access: "public",
      description:
        "Export a bounded, staff-authorized category sales report as deterministic CSV without order or customer identifiers.",
      input: categorySalesCsvInputSchema,
      async run(input, context) {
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
              const exported = buildDownloadReportCsvExport({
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
              return exported;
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
                await config.listAuthorizedOrders({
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
  ] as const;
}
