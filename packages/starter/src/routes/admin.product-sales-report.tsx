import { adminPath, hasPermission } from "@tanstack/cms-core";
import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { formatMoney } from "tancommerce/money";
import { useState } from "react";
import { z } from "zod";
import { AdminDataTable } from "../admin-data-table.tsx";
import { privateHeaders } from "../checkout-client.ts";
import { getSalesReportComparisonDateRange } from "../sales-report-date-comparison.ts";
import type {
  SalesReportDatePreset,
  SalesReportPeriodComparison,
} from "../sales-report-date-comparison.ts";
import { buildSalesReportSummaryMetrics } from "../sales-report-summary-metrics.ts";
import { SalesReportChart } from "../sales-report-chart-view.tsx";
import "../admin-commerce.css";

const reportSortFields = [
  "product",
  "sku",
  "itemsSold",
  "netSales",
  "orders",
  "variationsSold",
] as const;
const productSalesDatePresetSchema = z.enum([
  "today",
  "yesterday",
  "week_to_date",
  "last_week",
  "month_to_date",
  "last_month",
  "quarter_to_date",
  "last_quarter",
  "year_to_date",
  "last_year",
]);
const productSalesDatePresetOptions = [
  ["today", "Today"],
  ["yesterday", "Yesterday"],
  ["week_to_date", "Week to date"],
  ["last_week", "Last week"],
  ["month_to_date", "Month to date"],
  ["last_month", "Last month"],
  ["quarter_to_date", "Quarter to date"],
  ["last_quarter", "Last quarter"],
  ["year_to_date", "Year to date"],
  ["last_year", "Last year"],
] as const;
const productComparisonLimit = 20;
const productComparisonIdsSchema = z
  .array(z.string().trim().min(1).max(256))
  .min(1)
  .max(productComparisonLimit)
  .refine((ids) => new Set(ids).size === ids.length);
const productCategoryFilterLimit = 20;
const productCategoryFilterIdsSchema = z
  .array(z.string().trim().min(1).max(256))
  .min(1)
  .max(productCategoryFilterLimit)
  .refine((ids) => new Set(ids).size === ids.length);
function parseProductComparisonIds(value?: string | ReadonlyArray<string>) {
  if (value === undefined || value === "") {
    return [];
  }
  if (Array.isArray(value)) {
    const result = productComparisonIdsSchema.safeParse(value);
    return result.success ? result.data : [];
  }
  if (typeof value !== "string") {
    return [];
  }
  if (value.trimStart().startsWith("[")) {
    try {
      const decoded: unknown = JSON.parse(value);
      const result = productComparisonIdsSchema.safeParse(decoded);
      return result.success ? result.data : [];
    } catch {
      return [];
    }
  }
  const single = productComparisonIdsSchema.safeParse([value]);
  return single.success ? single.data : [];
}
function parseProductCategoryFilterIds(value?: string | ReadonlyArray<string>) {
  if (value === undefined || value === "") {
    return [];
  }
  if (Array.isArray(value)) {
    const result = productCategoryFilterIdsSchema.safeParse(value);
    return result.success ? result.data : [];
  }
  if (typeof value !== "string") {
    return [];
  }
  if (value.trimStart().startsWith("[")) {
    try {
      const decoded: unknown = JSON.parse(value);
      const result = productCategoryFilterIdsSchema.safeParse(decoded);
      return result.success ? result.data : [];
    } catch {
      return [];
    }
  }
  const single = productCategoryFilterIdsSchema.safeParse([value]);
  return single.success ? single.data : [];
}
const searchSchema = z
  .object({
    startDate: z.iso.date().optional(),
    endDate: z.iso.date().optional(),
    datePreset: z.union([z.literal(""), productSalesDatePresetSchema]).optional(),
    compareTo: z.enum(["previous_period", "previous_year"]).optional(),
    page: z.coerce.number().int().min(1).max(100_000).optional(),
    pageSize: z.enum(["10", "25", "50", "100"]).optional(),
    productId: z.string().min(1).max(256).optional(),
    q: z.string().trim().max(100).optional(),
    groupBy: z.enum(["variant", "product"]).optional(),
    categoryIds: z
      .union([
        z.string().max(32_000),
        z.array(z.string().trim().min(1).max(256)).min(1).max(productCategoryFilterLimit),
      ])
      .optional(),
    categoryMatch: z.enum(["all", "any"]).optional(),
    categorySearch: z.string().trim().min(1).max(100).optional(),
    categoryPickerCursor: z.string().min(1).max(1024).optional(),
    compareIds: z
      .union([
        z.string().max(32_000),
        z.array(z.string().trim().min(1).max(256)).min(1).max(productComparisonLimit),
      ])
      .optional(),
    productSearch: z.string().trim().min(1).max(100).optional(),
    productPickerCursor: z.string().min(1).max(1024).optional(),
    cursor: z
      .string()
      .regex(/^(0|[1-9]\d{0,14})$/)
      .optional(),
    sortBy: z.enum(reportSortFields).optional(),
    direction: z.enum(["asc", "desc"]).optional(),
    exportJob: z.uuid().optional(),
  })
  .superRefine(({ compareIds, categoryIds }, context) => {
    if (compareIds && parseProductComparisonIds(compareIds).length === 0) {
      context.addIssue({
        code: "custom",
        message: `Choose up to ${productComparisonLimit} distinct products for comparison.`,
        path: ["compareIds"],
      });
    }
    if (categoryIds && parseProductCategoryFilterIds(categoryIds).length === 0) {
      context.addIssue({
        code: "custom",
        message: `Choose up to ${productCategoryFilterLimit} distinct product categories.`,
        path: ["categoryIds"],
      });
    }
  });
const productSalesReportBaseSchema = z.object({
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  timeZone: z.string().min(1),
  weekStartsOn: z
    .union([
      z.literal(0),
      z.literal(1),
      z.literal(2),
      z.literal(3),
      z.literal(4),
      z.literal(5),
      z.literal(6),
    ])
    .optional(),
  dateBasis: z.literal("order_placement"),
  refundAttribution: z.literal("original_order_placement"),
  ordersIncluded: z.int().nonnegative(),
  ordersMissingSalesSnapshot: z.int().nonnegative(),
  ordersMissingRefundAllocation: z.int().nonnegative(),
  complete: z.boolean(),
  totalsByCurrency: z.array(
    z.object({
      currency: z.string().regex(/^[A-Z]{3}$/),
      itemsSold: z.int().nonnegative(),
      netSales: z.int().nonnegative(),
      orders: z.int().nonnegative(),
    }),
  ),
  dailyTotalsByCurrency: z
    .array(
      z.object({
        date: z.iso.date(),
        currency: z.string().regex(/^[A-Z]{3}$/),
        itemsSold: z.int().nonnegative(),
        netSales: z.int().nonnegative(),
        orders: z.int().nonnegative(),
      }),
    )
    .optional(),
  dailyTotalsByProduct: z
    .array(
      z.strictObject({
        date: z.iso.date(),
        productId: z.string().min(1),
        currency: z.string().regex(/^[A-Z]{3}$/),
        itemsSold: z.int().nonnegative(),
        netSales: z.int().nonnegative(),
        orders: z.int().nonnegative(),
      }),
    )
    .optional(),
  hourlyTotalsBySlot: z
    .array(
      z.strictObject({
        hour: z.string().regex(/^(?:[01]\d|2[0-3]):00$/),
        utcOffset: z.string().regex(/^[+-]\d{2}:\d{2}(?::\d{2})?$/),
        totalsByCurrency: z.array(
          z.strictObject({
            currency: z.string().regex(/^[A-Z]{3}$/),
            itemsSold: z.int().nonnegative(),
            netSales: z.int().nonnegative(),
            orders: z.int().nonnegative(),
          }),
        ),
      }),
    )
    .optional(),
  hourlyTotalsByProductSlot: z
    .array(
      z.strictObject({
        hour: z.string().regex(/^(?:[01]\d|2[0-3]):00$/),
        utcOffset: z.string().regex(/^[+-]\d{2}:\d{2}(?::\d{2})?$/),
        totalsByProductCurrency: z.array(
          z.strictObject({
            productId: z.string().min(1),
            currency: z.string().regex(/^[A-Z]{3}$/),
            itemsSold: z.int().nonnegative(),
            netSales: z.int().nonnegative(),
            orders: z.int().nonnegative(),
          }),
        ),
      }),
    )
    .optional(),
  totalItems: z.int().nonnegative(),
  nextCursor: z.string().nullable(),
});
const productSalesVariantReportSchema = productSalesReportBaseSchema.extend({
  groupBy: z.literal("variant"),
  variationChartItems: z
    .array(
      z.strictObject({
        variantId: z.string().min(1),
        sku: z.string().min(1).nullable(),
      }),
    )
    .optional(),
  dailyTotalsByVariant: z
    .array(
      z.strictObject({
        date: z.iso.date(),
        variantId: z.string().min(1),
        currency: z.string().regex(/^[A-Z]{3}$/),
        itemsSold: z.int().nonnegative(),
        netSales: z.int().nonnegative(),
        orders: z.int().nonnegative(),
      }),
    )
    .optional(),
  hourlyTotalsByVariantSlot: z
    .array(
      z.strictObject({
        hour: z.string().regex(/^(?:[01]\d|2[0-3]):00$/),
        utcOffset: z.string().regex(/^[+-]\d{2}:\d{2}(?::\d{2})?$/),
        totalsByVariantCurrency: z.array(
          z.strictObject({
            variantId: z.string().min(1),
            currency: z.string().regex(/^[A-Z]{3}$/),
            itemsSold: z.int().nonnegative(),
            netSales: z.int().nonnegative(),
            orders: z.int().nonnegative(),
          }),
        ),
      }),
    )
    .optional(),
  items: z.array(
    z.object({
      variantId: z.string().min(1),
      productId: z.string().min(1).nullable(),
      productTitle: z.string().min(1),
      sku: z.string().min(1).nullable(),
      stockState: z.enum(["tracked", "untracked", "unavailable"]),
      stockQuantity: z.int().nonnegative().safe().nullable(),
      stockStatus: z.enum(["in_stock", "out_of_stock", "on_backorder"]).nullable(),
      categories: z.array(
        z.object({ categoryId: z.string().min(1), categoryName: z.string().min(1) }),
      ),
      currency: z.string().regex(/^[A-Z]{3}$/),
      itemsSold: z.int().nonnegative(),
      netSales: z.int().nonnegative(),
      orders: z.int().nonnegative(),
    }),
  ),
});
const productSalesProductRowSchema = z.object({
  productId: z.string().min(1).nullable(),
  productTitle: z.string().min(1),
  categories: z.array(z.object({ categoryId: z.string().min(1), categoryName: z.string().min(1) })),
  stockState: z.enum(["tracked", "untracked", "mixed", "unavailable"]).optional(),
  stockQuantity: z.int().nonnegative().safe().nullable().optional(),
  stockStatus: z.enum(["in_stock", "out_of_stock", "on_backorder"]).nullable().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  variationsSold: z.int().nonnegative(),
  itemsSold: z.int().nonnegative(),
  netSales: z.int().nonnegative(),
  orders: z.int().nonnegative(),
});
const productSalesProductReportSchema = productSalesReportBaseSchema.extend({
  groupBy: z.literal("product"),
  items: z.array(productSalesProductRowSchema),
  comparisonItems: z.array(productSalesProductRowSchema),
});
const productSalesReportSchema = z.discriminatedUnion("groupBy", [
  productSalesVariantReportSchema,
  productSalesProductReportSchema,
]);
type ProductSalesReport = z.infer<typeof productSalesReportSchema>;
type SortBy = (typeof reportSortFields)[number];
type Direction = "asc" | "desc";

function productStockStatusLabel(
  stockStatus: "in_stock" | "out_of_stock" | "on_backorder" | null | undefined,
) {
  if (stockStatus === "in_stock") {
    return "In stock";
  }
  if (stockStatus === "out_of_stock") {
    return "Out of stock";
  }
  if (stockStatus === "on_backorder") {
    return "On backorder";
  }
  return "Unavailable";
}

function productStockQuantityLabel(
  stockState: "tracked" | "untracked" | "mixed" | "unavailable" | undefined,
  stockQuantity: number | null | undefined,
) {
  if (stockState === "tracked") {
    return stockQuantity ?? "Unavailable";
  }
  if (stockState === "untracked") {
    return "Not tracked";
  }
  if (stockState === "mixed") {
    return "Mixed tracking";
  }
  return "Unavailable";
}
const productSalesPickerOptionSchema = z.object({ id: z.string().min(1), name: z.string().min(1) });
const productSalesPickerSchema = z.object({
  items: z.array(productSalesPickerOptionSchema),
  selected: z.array(productSalesPickerOptionSchema),
  missingSelectedIds: z.array(z.string().min(1)),
  nextCursor: z.string().nullable(),
});
type ProductSalesPicker = z.infer<typeof productSalesPickerSchema>;

function hasProductComparisonChartData(
  report: ProductSalesReport,
  selectedProductIds?: ReadonlyArray<string>,
) {
  if (report.groupBy !== "product" || (selectedProductIds?.length ?? 0) < 2) {
    return true;
  }
  return (
    report.dailyTotalsByProduct !== undefined &&
    (report.startDate !== report.endDate || report.hourlyTotalsByProductSlot !== undefined)
  );
}

function hasVariableProductChartData(report: ProductSalesReport) {
  if (report.groupBy !== "variant" || report.variationChartItems === undefined) {
    return true;
  }
  return (
    report.dailyTotalsByVariant !== undefined &&
    (report.startDate !== report.endDate || report.hourlyTotalsByVariantSlot !== undefined)
  );
}
const productCategoryPickerOptionSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
});
const productCategoryPickerSchema = z.object({
  items: z.array(productCategoryPickerOptionSchema),
  selected: z.array(productCategoryPickerOptionSchema),
  missingSelectedIds: z.array(z.string().min(1)),
  nextCursor: z.string().nullable(),
});
type ProductCategoryPicker = z.infer<typeof productCategoryPickerSchema>;
const productSalesCsvExportSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ready"),
    csv: z.string(),
    fileName: z.string().min(1),
    rowCount: z.int().nonnegative(),
    complete: z.boolean(),
    ordersIncluded: z.int().nonnegative(),
    ordersMissingSalesSnapshot: z.int().nonnegative(),
    ordersMissingRefundAllocation: z.int().nonnegative(),
  }),
  z.object({
    status: z.literal("limit_exceeded"),
    rowCount: z.int().positive(),
    rowLimit: z.int().positive(),
  }),
]);
const productSalesCsvExportJobStatusSchema = z.object({
  status: z.enum(["queued", "processing", "ready", "failed", "expired"]),
  fileName: z.string().min(1).optional(),
  rowCount: z.int().nonnegative().optional(),
  complete: z.boolean().optional(),
  expiresAt: z.int().positive().optional(),
  mailStatus: z.enum(["pending", "sending", "sent", "failed"]),
  failureCode: z.enum(["row_limit", "authorization_revoked", "processing", "email"]).optional(),
});
const productSalesCsvExportJobRequestSchema = z.object({
  status: z.enum(["queued", "processing", "ready", "failed", "expired"]),
  jobId: z.uuid(),
});
const productSalesCsvExportJobDownloadSchema = z.object({
  status: z.literal("ready"),
  fileName: z.string().min(1),
  csv: z.string(),
});
type ProductSalesCsvExportJobStatus = z.infer<typeof productSalesCsvExportJobStatusSchema>;

function downloadCsv(fileName: string, csv: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

type ProductSalesReportRequestInput = {
  startDate?: string;
  endDate?: string;
  datePreset?: z.infer<typeof productSalesDatePresetSchema>;
  productId?: string;
  search?: string;
  categoryIds?: ReadonlyArray<string>;
  categoryMatch?: "all" | "any";
  comparisonProductIds?: ReadonlyArray<string>;
  cursor?: string;
  groupBy: "variant" | "product";
  sortBy: SortBy;
  direction?: Direction;
  limit?: number;
};
type ProductSalesReportRequester = (
  request: Request,
  input: ProductSalesReportRequestInput,
) => Promise<Response>;

const requestProductSalesReport: ProductSalesReportRequester = async (request, input) => {
  const { cmsCheckoutRequest } = await import("../checkout-host.ts");
  return cmsCheckoutRequest(request, "tancommerceGetProductSalesReport", input);
};

export async function loadProductSalesReport(
  request: Request,
  input: {
    startDate?: string;
    endDate?: string;
    datePreset?: "" | z.infer<typeof productSalesDatePresetSchema>;
    compareTo?: SalesReportPeriodComparison;
    limit?: number;
    productId?: string;
    q?: string;
    groupBy: "variant" | "product";
    cursor?: string;
    sortBy: SortBy;
    direction?: Direction;
    selectedProductIds?: ReadonlyArray<string>;
    productSearch?: string;
    productPickerCursor?: string;
    selectedCategoryIds?: ReadonlyArray<string>;
    categoryMatch?: "all" | "any";
    categorySearch?: string;
    categoryPickerCursor?: string;
  },
  reportRequester: ProductSalesReportRequester = requestProductSalesReport,
) {
  const datePreset =
    input.datePreset !== undefined
      ? input.datePreset || undefined
      : !input.startDate && !input.endDate
        ? "month_to_date"
        : undefined;
  if (!datePreset && !input.startDate && !input.endDate) {
    return {
      report: null,
      reportUnavailable: input.datePreset === "",
      productPicker: null,
      productPickerUnavailable: false,
      categoryPicker: null,
      categoryPickerUnavailable: false,
      periodComparison: input.compareTo
        ? {
            compareTo: input.compareTo,
            startDate: "",
            endDate: "",
            report: null,
            reportUnavailable: true,
          }
        : null,
    };
  }
  if (!datePreset && (!input.startDate || !input.endDate)) {
    return {
      report: null,
      reportUnavailable: true,
      productPicker: null,
      productPickerUnavailable: false,
      categoryPicker: null,
      categoryPickerUnavailable: false,
      periodComparison: input.compareTo
        ? {
            compareTo: input.compareTo,
            startDate: "",
            endDate: "",
            report: null,
            reportUnavailable: true,
          }
        : null,
    };
  }
  const reportPromise = (async () => {
    try {
      const response = await reportRequester(request, {
        ...(datePreset ? { datePreset } : { startDate: input.startDate, endDate: input.endDate }),
        ...(input.productId ? { productId: input.productId } : null),
        ...(input.q ? { search: input.q } : null),
        ...(input.selectedCategoryIds?.length
          ? {
              categoryIds: [...input.selectedCategoryIds],
              categoryMatch: input.categoryMatch ?? "all",
            }
          : null),
        ...(input.groupBy === "product" && input.selectedProductIds?.length
          ? { comparisonProductIds: [...input.selectedProductIds] }
          : null),
        groupBy: input.groupBy,
        ...(input.cursor ? { cursor: input.cursor } : null),
        sortBy: input.sortBy,
        ...(input.direction ? { direction: input.direction } : null),
        limit: input.limit ?? 25,
      });
      if (!response.ok) {
        return { report: null, reportUnavailable: true };
      }
      const body: unknown = await response.json();
      const parsed = z.object({ result: productSalesReportSchema }).safeParse(body);
      return parsed.success &&
        hasProductComparisonChartData(parsed.data.result, input.selectedProductIds) &&
        hasVariableProductChartData(parsed.data.result)
        ? { report: parsed.data.result, reportUnavailable: false }
        : { report: null, reportUnavailable: true };
    } catch {
      return { report: null, reportUnavailable: true };
    }
  })();
  const pickerRequested = Boolean(input.productSearch || input.selectedProductIds?.length);
  const pickerPromise = pickerRequested
    ? (async () => {
        try {
          const { cmsCheckoutRequest } = await import("../checkout-host.ts");
          const response = await cmsCheckoutRequest(
            request,
            "tancommerceSearchProductSalesReportProducts",
            {
              ...(input.productSearch ? { search: input.productSearch } : null),
              ...(input.productPickerCursor ? { cursor: input.productPickerCursor } : null),
              ...(input.selectedProductIds?.length
                ? { selectedProductIds: [...input.selectedProductIds] }
                : null),
            },
          );
          if (!response.ok) {
            return { productPicker: null, productPickerUnavailable: true };
          }
          const body: unknown = await response.json();
          const parsed = z.object({ result: productSalesPickerSchema }).safeParse(body);
          return parsed.success
            ? { productPicker: parsed.data.result, productPickerUnavailable: false }
            : { productPicker: null, productPickerUnavailable: true };
        } catch {
          return { productPicker: null, productPickerUnavailable: true };
        }
      })()
    : Promise.resolve({ productPicker: null, productPickerUnavailable: false });
  const categoryPickerRequested = Boolean(
    input.categorySearch || input.selectedCategoryIds?.length,
  );
  const categoryPickerPromise = categoryPickerRequested
    ? (async () => {
        try {
          const { cmsCheckoutRequest } = await import("../checkout-host.ts");
          const response = await cmsCheckoutRequest(
            request,
            "tancommerceSearchCategorySalesReportCategories",
            {
              ...(input.categorySearch ? { search: input.categorySearch } : null),
              ...(input.categoryPickerCursor ? { cursor: input.categoryPickerCursor } : null),
              ...(input.selectedCategoryIds?.length
                ? { selectedCategoryIds: [...input.selectedCategoryIds] }
                : null),
            },
          );
          if (!response.ok) {
            return { categoryPicker: null, categoryPickerUnavailable: true };
          }
          const body: unknown = await response.json();
          const parsed = z.object({ result: productCategoryPickerSchema }).safeParse(body);
          return parsed.success
            ? { categoryPicker: parsed.data.result, categoryPickerUnavailable: false }
            : { categoryPicker: null, categoryPickerUnavailable: true };
        } catch {
          return { categoryPicker: null, categoryPickerUnavailable: true };
        }
      })()
    : Promise.resolve({ categoryPicker: null, categoryPickerUnavailable: false });
  const [report, productPicker, categoryPicker] = await Promise.all([
    reportPromise,
    pickerPromise,
    categoryPickerPromise,
  ]);
  if (!input.compareTo) {
    return { ...report, ...productPicker, ...categoryPicker, periodComparison: null };
  }
  if (!report.report) {
    return {
      ...report,
      ...productPicker,
      ...categoryPicker,
      periodComparison: {
        compareTo: input.compareTo,
        startDate: "",
        endDate: "",
        report: null,
        reportUnavailable: true,
      },
    };
  }

  const previousRange = getSalesReportComparisonDateRange(
    { startDate: report.report.startDate, endDate: report.report.endDate },
    input.compareTo,
    datePreset || undefined,
  );
  if (!previousRange) {
    return {
      ...report,
      ...productPicker,
      ...categoryPicker,
      periodComparison: {
        compareTo: input.compareTo,
        startDate: "",
        endDate: "",
        report: null,
        reportUnavailable: true,
      },
    };
  }

  let previous: { report: ProductSalesReport | null; reportUnavailable: boolean };
  try {
    const response = await reportRequester(request, {
      ...previousRange,
      ...(input.productId ? { productId: input.productId } : null),
      ...(input.q ? { search: input.q } : null),
      ...(input.selectedCategoryIds?.length
        ? {
            categoryIds: [...input.selectedCategoryIds],
            categoryMatch: input.categoryMatch ?? "all",
          }
        : null),
      ...(input.groupBy === "product" && input.selectedProductIds?.length
        ? { comparisonProductIds: [...input.selectedProductIds] }
        : null),
      groupBy: input.groupBy,
      sortBy: "itemsSold",
      direction: "desc",
      limit: input.limit ?? 25,
    });
    const body: unknown = response.ok ? await response.json() : null;
    const parsed = z.object({ result: productSalesReportSchema }).safeParse(body);
    previous =
      parsed.success &&
      hasProductComparisonChartData(parsed.data.result, input.selectedProductIds) &&
      hasVariableProductChartData(parsed.data.result)
        ? { report: parsed.data.result, reportUnavailable: false }
        : { report: null, reportUnavailable: true };
  } catch {
    previous = { report: null, reportUnavailable: true };
  }

  return {
    ...report,
    ...productPicker,
    ...categoryPicker,
    periodComparison: {
      compareTo: input.compareTo,
      ...previousRange,
      ...previous,
    },
  };
}

async function loadProductSalesReportCsvExportJob(request: Request, jobId: string) {
  try {
    const { cmsCheckoutRequest } = await import("../checkout-host.ts");
    const response = await cmsCheckoutRequest(
      request,
      "tancommerceGetProductSalesReportCsvExportJob",
      { jobId },
    );
    const body: unknown = response.ok ? await response.json() : null;
    const parsed = z.object({ result: productSalesCsvExportJobStatusSchema }).safeParse(body);
    return parsed.success ? parsed.data.result : null;
  } catch {
    return null;
  }
}

const load = createServerFn({ method: "GET" })
  .validator(searchSchema)
  .handler(async ({ data }) => {
    const pageSize = Number(data.pageSize ?? "25");
    const { page, pageSize: _pageSize, exportJob, ...reportInput } = data;
    const request = getRequest();
    const reportPromise = loadProductSalesReport(request, {
      ...reportInput,
      ...(page !== undefined ? { cursor: String((page - 1) * pageSize) } : null),
      limit: pageSize,
      groupBy: data.groupBy ?? "variant",
      sortBy: data.sortBy ?? "itemsSold",
      selectedProductIds: parseProductComparisonIds(data.compareIds),
      selectedCategoryIds: parseProductCategoryFilterIds(data.categoryIds),
    });
    const exportJobPromise = exportJob
      ? loadProductSalesReportCsvExportJob(request, exportJob)
      : Promise.resolve(null);
    const [report, exportJobStatus] = await Promise.all([reportPromise, exportJobPromise]);
    return {
      ...report,
      exportJobStatus,
      exportJobUnavailable: Boolean(exportJob && !exportJobStatus),
    };
  });

function reportHref(input: {
  startDate?: string;
  endDate?: string;
  datePreset?: "" | z.infer<typeof productSalesDatePresetSchema>;
  compareTo?: SalesReportPeriodComparison;
  productId?: string;
  q?: string;
  groupBy: "variant" | "product";
  page?: number;
  pageSize?: string;
  cursor?: string;
  comparisonProductIds?: ReadonlyArray<string>;
  categoryIds?: ReadonlyArray<string>;
  categoryMatch?: "all" | "any";
  sortBy: SortBy;
  direction: Direction;
}) {
  const params = new URLSearchParams({ sortBy: input.sortBy, direction: input.direction });
  if (input.startDate) {
    params.set("startDate", input.startDate);
  }
  if (input.endDate) {
    params.set("endDate", input.endDate);
  }
  if (input.datePreset) {
    params.set("datePreset", input.datePreset);
  }
  if (input.compareTo) {
    params.set("compareTo", input.compareTo);
  }
  if (input.productId) {
    params.set("productId", input.productId);
  }
  if (input.q) {
    params.set("q", input.q);
  }
  if (input.groupBy !== "variant") {
    params.set("groupBy", input.groupBy);
  }
  if (input.page !== undefined) {
    params.set("page", String(input.page));
  } else if (input.cursor) {
    params.set("cursor", input.cursor);
  }
  params.set("pageSize", input.pageSize ?? "25");
  if (input.comparisonProductIds?.length) {
    params.set("compareIds", JSON.stringify(input.comparisonProductIds));
  }
  if (input.categoryIds?.length) {
    params.set("categoryIds", JSON.stringify(input.categoryIds));
    params.set("categoryMatch", input.categoryMatch ?? "all");
  }
  return `${adminPath("/product-sales-report")}?${params}`;
}

function categorySalesHref(input: {
  startDate: string;
  endDate: string;
  categoryId: string;
  datePreset?: SalesReportDatePreset;
  compareTo?: SalesReportPeriodComparison;
}) {
  const params = new URLSearchParams({
    startDate: input.startDate,
    endDate: input.endDate,
    categoryId: input.categoryId,
  });
  if (input.datePreset) {
    params.set("datePreset", input.datePreset);
  }
  if (input.compareTo) {
    params.set("compareTo", input.compareTo);
  }
  return `${adminPath("/category-sales-report")}?${params}`;
}

function renderProductCategories(
  categories: ReadonlyArray<{ categoryId: string; categoryName: string }>,
  report: Pick<ProductSalesReport, "startDate" | "endDate">,
  datePreset?: SalesReportDatePreset,
  compareTo?: SalesReportPeriodComparison,
) {
  if (categories.length === 0) {
    return "No current category";
  }
  return categories.map((category, index) => (
    <span key={category.categoryId}>
      {index > 0 ? ", " : null}
      <a
        href={categorySalesHref({
          startDate: report.startDate,
          endDate: report.endDate,
          categoryId: category.categoryId,
          datePreset,
          compareTo,
        })}
      >
        {category.categoryName}
      </a>
    </span>
  ));
}

function productSalesDetailHref(
  productId: string,
  report: Pick<ProductSalesReport, "startDate" | "endDate">,
  categoryIds: ReadonlyArray<string> = [],
  categoryMatch: "all" | "any" = "all",
  datePreset?: "" | z.infer<typeof productSalesDatePresetSchema>,
  compareTo?: SalesReportPeriodComparison,
) {
  return reportHref({
    startDate: report.startDate,
    endDate: report.endDate,
    datePreset,
    compareTo,
    productId,
    groupBy: "variant",
    categoryIds,
    categoryMatch,
    sortBy: "itemsSold",
    direction: "desc",
  });
}

function renderProductSalesTitle(
  productId: string | null,
  productTitle: string,
  report: Pick<ProductSalesReport, "startDate" | "endDate">,
  categoryIds: ReadonlyArray<string> = [],
  categoryMatch: "all" | "any" = "all",
  datePreset?: "" | z.infer<typeof productSalesDatePresetSchema>,
  compareTo?: SalesReportPeriodComparison,
) {
  return productId ? (
    <a
      href={productSalesDetailHref(
        productId,
        report,
        categoryIds,
        categoryMatch,
        datePreset,
        compareTo,
      )}
      aria-label={`View sales details for ${productTitle}`}
    >
      {productTitle}
    </a>
  ) : (
    productTitle
  );
}

function formatProductSalesMetricValue(value: number, currency?: string) {
  return currency
    ? formatMoney({ amount: value, currency })
    : new Intl.NumberFormat().format(value);
}

function formatProductSalesMetricChange(ratio: number) {
  return new Intl.NumberFormat(undefined, {
    style: "percent",
    signDisplay: "exceptZero",
    maximumFractionDigits: 1,
  }).format(ratio);
}

export const Route = createFileRoute("/admin/product-sales-report")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) =>
    load({
      data: {
        ...deps,
        groupBy: deps.groupBy ?? "variant",
        sortBy: deps.sortBy ?? "itemsSold",
      },
    }),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Product sales report · Admin" }] }),
  component: ProductSalesReportScreen,
});

function ProductSalesReportScreen() {
  const result = Route.useLoaderData();
  const search = Route.useSearch();
  const { session } = Route.useRouteContext();
  const [csvExportBusy, setCsvExportBusy] = useState(false);
  const [csvExportMessage, setCsvExportMessage] = useState("");
  const [csvExportRequestId, setCsvExportRequestId] = useState<string | null>(null);
  const [csvExportJobStatus, setCsvExportJobStatus] =
    useState<ProductSalesCsvExportJobStatus | null>(result.exportJobStatus ?? null);
  const [csvExportJobUnavailable, setCsvExportJobUnavailable] = useState(
    result.exportJobUnavailable ?? false,
  );
  const canRead =
    (session.isAdmin || session.role === "editor") &&
    !session.agent &&
    !session.scope?.apiKeyId &&
    !session.scope?.collections &&
    hasPermission(session, "content.read");
  const report: ProductSalesReport | null = result.report;
  const periodComparison = "periodComparison" in result ? result.periodComparison : null;
  const variationChartItems =
    report?.groupBy === "variant" ? report.variationChartItems : undefined;
  const comparisonVariationChartItems =
    periodComparison?.report?.groupBy === "variant"
      ? periodComparison.report.variationChartItems
      : undefined;
  const variationChartSegments =
    variationChartItems === undefined
      ? undefined
      : [
          ...new Map(
            [...variationChartItems, ...(comparisonVariationChartItems ?? [])].map((item) => [
              item.variantId,
              item,
            ]),
          ).values(),
        ].map(({ variantId, sku }, index) => ({
          id: variantId,
          label: sku ?? `Variation ${index + 1}`,
        }));
  const summaryMetrics = report
    ? buildSalesReportSummaryMetrics(
        report.totalsByCurrency,
        periodComparison?.report?.totalsByCurrency,
        Boolean(report.complete && periodComparison?.report?.complete),
      )
    : [];
  const productReport = report?.groupBy === "product" ? report : null;
  const query = search.q?.trim() || undefined;
  const comparisonProductIds = parseProductComparisonIds(search.compareIds);
  const categoryFilterIds = parseProductCategoryFilterIds(search.categoryIds);
  const categoryMatch = search.categoryMatch ?? "all";
  const productPicker: ProductSalesPicker | null = result.productPicker;
  const productPickerUnavailable = result.productPickerUnavailable;
  const categoryPicker: ProductCategoryPicker | null = result.categoryPicker;
  const categoryPickerUnavailable = result.categoryPickerUnavailable;
  const firstProductSelectionRowIds = new Set<string>();
  const visibleProductIds = new Set<string>();
  const seenProductIds = new Set<string>();
  if (productReport) {
    for (const item of productReport.items) {
      if (item.productId) {
        visibleProductIds.add(item.productId);
        if (!seenProductIds.has(item.productId)) {
          firstProductSelectionRowIds.add(`${item.productId}:${item.currency}`);
          seenProductIds.add(item.productId);
        }
      }
    }
  }
  const comparisonProductIdsOutsidePage = comparisonProductIds.filter(
    (productId) => !visibleProductIds.has(productId),
  );
  const groupBy = search.groupBy ?? "variant";
  const pageSize = Number(search.pageSize ?? "25");
  const pageOffset =
    search.page !== undefined ? (search.page - 1) * pageSize : Number(search.cursor ?? "0");
  const currentPage = Math.floor(pageOffset / pageSize) + 1;
  const totalItems = report?.totalItems ?? report?.items.length ?? 0;
  const totalPages = Math.ceil(totalItems / pageSize);
  const currentPageOutOfRange = totalPages > 0 && currentPage > totalPages;
  const sortBy = search.sortBy ?? "itemsSold";
  const direction =
    search.direction ??
    (sortBy === "product" || (groupBy === "variant" && sortBy === "sku") ? "asc" : "desc");
  const currentReportHref = (
    input: Omit<
      Parameters<typeof reportHref>[0],
      "categoryIds" | "categoryMatch" | "datePreset" | "compareTo"
    >,
  ) =>
    reportHref({
      ...input,
      datePreset: search.datePreset,
      compareTo: search.compareTo,
      categoryIds: categoryFilterIds,
      categoryMatch,
      pageSize: String(pageSize),
    });

  async function exportProductSalesCsv() {
    if (!report) {
      return;
    }
    setCsvExportBusy(true);
    setCsvExportMessage("Preparing product sales CSV.");
    try {
      const exportInput = {
        startDate: report.startDate,
        endDate: report.endDate,
        groupBy,
        ...(search.productId ? { productId: search.productId } : null),
        ...(query ? { search: query } : null),
        ...(categoryFilterIds.length ? { categoryIds: categoryFilterIds, categoryMatch } : null),
        sortBy,
        direction,
      };
      if (totalItems > pageSize) {
        const requestId = csvExportRequestId ?? window.crypto.randomUUID();
        setCsvExportRequestId(requestId);
        const requestUrl = new URL(
          "/api/cms/v1/ops/tancommerceRequestProductSalesReportCsvExport",
          window.location.origin,
        );
        const response = await fetch(requestUrl, {
          method: "POST",
          headers: { accept: "application/json", "content-type": "application/json" },
          body: JSON.stringify({ ...exportInput, requestId }),
          cache: "no-store",
          credentials: "same-origin",
        });
        const body: unknown = await response.json().catch(() => null);
        const parsed = z.object({ result: productSalesCsvExportJobRequestSchema }).safeParse(body);
        if (!response.ok || !parsed.success) {
          throw new Error("Background product sales CSV delivery is unavailable.");
        }
        const url = new URL(window.location.href);
        url.searchParams.set("exportJob", parsed.data.result.jobId);
        window.history.replaceState(null, "", url);
        setCsvExportRequestId(null);
        setCsvExportJobUnavailable(false);
        setCsvExportJobStatus({
          status: parsed.data.result.status,
          mailStatus: "pending",
        });
        setCsvExportMessage(
          "This report spans multiple pages. We queued it and will email a secure download link when it is ready.",
        );
        return;
      }
      const url = new URL(
        "/api/cms/v1/ops/tancommerceExportProductSalesReportCsv",
        window.location.origin,
      );
      url.searchParams.set("input", JSON.stringify(exportInput));
      const response = await fetch(url, {
        headers: { accept: "application/json" },
        cache: "no-store",
        credentials: "same-origin",
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error("Product sales CSV export failed.");
      }
      const parsed = z.object({ result: productSalesCsvExportSchema }).safeParse(body);
      if (!parsed.success) {
        throw new Error("Product sales CSV export response was invalid.");
      }
      const exported = parsed.data.result;
      if (exported.status === "limit_exceeded") {
        setCsvExportMessage(
          `The filtered report has ${exported.rowCount} rows. Refine the search to export at most ${exported.rowLimit} rows.`,
        );
        return;
      }
      downloadCsv(exported.fileName, exported.csv);
      const rowType = groupBy === "product" ? "product row" : "variant row";
      setCsvExportMessage(
        `Downloaded ${exported.rowCount} ${rowType}${exported.rowCount === 1 ? "" : "s"}${exported.complete ? "." : ". The exported report is marked incomplete."}`,
      );
    } catch {
      setCsvExportMessage(
        totalItems > pageSize
          ? "Multi-page CSV delivery is not configured. The host needs a current staff identity resolver, a secure app origin, a mail adapter, and a running CMS scheduler."
          : "Product sales CSV export is unavailable. Check staff access and retry.",
      );
    } finally {
      setCsvExportBusy(false);
    }
  }

  async function refreshProductSalesCsvExportJob() {
    const jobId = search.exportJob;
    if (!jobId) {
      return;
    }
    setCsvExportBusy(true);
    try {
      const url = new URL(
        "/api/cms/v1/ops/tancommerceGetProductSalesReportCsvExportJob",
        window.location.origin,
      );
      url.searchParams.set("input", JSON.stringify({ jobId }));
      const response = await fetch(url, {
        headers: { accept: "application/json" },
        cache: "no-store",
        credentials: "same-origin",
      });
      const body: unknown = response.ok ? await response.json().catch(() => null) : null;
      const parsed = z.object({ result: productSalesCsvExportJobStatusSchema }).safeParse(body);
      setCsvExportJobStatus(parsed.success ? parsed.data.result : null);
      setCsvExportJobUnavailable(!parsed.success);
    } catch {
      setCsvExportJobStatus(null);
      setCsvExportJobUnavailable(true);
    } finally {
      setCsvExportBusy(false);
    }
  }

  async function downloadQueuedProductSalesCsv() {
    const jobId = search.exportJob;
    if (!jobId) {
      return;
    }
    setCsvExportBusy(true);
    try {
      const url = new URL(
        "/api/cms/v1/ops/tancommerceDownloadProductSalesReportCsvExport",
        window.location.origin,
      );
      url.searchParams.set("input", JSON.stringify({ jobId }));
      const response = await fetch(url, {
        headers: { accept: "application/json" },
        cache: "no-store",
        credentials: "same-origin",
      });
      const body: unknown = response.ok ? await response.json().catch(() => null) : null;
      const parsed = z.object({ result: productSalesCsvExportJobDownloadSchema }).safeParse(body);
      if (!parsed.success) {
        throw new Error("The product sales CSV is unavailable.");
      }
      downloadCsv(parsed.data.result.fileName, parsed.data.result.csv);
      setCsvExportMessage(
        csvExportJobStatus?.complete === false
          ? "Downloaded the queued product sales CSV. The report is marked incomplete."
          : "Downloaded the queued product sales CSV.",
      );
    } catch {
      setCsvExportMessage(
        "The product sales CSV is unavailable or has expired. Refresh status and retry.",
      );
    } finally {
      setCsvExportBusy(false);
    }
  }

  const content = (
    <main className="cms-commerce-admin">
      <h1>Product sales report</h1>
      <p>
        Paid product units and tax-exclusive net sales from saved orders, grouped by {groupBy} and
        currency using the store-local order placement date.
      </p>
      {search.exportJob ? (
        <section aria-label="Product sales CSV export" aria-live="polite">
          <h2>CSV export status</h2>
          <p role="status">
            {csvExportJobUnavailable
              ? "This export is unavailable. Confirm you are signed in as the staff account that requested it."
              : csvExportJobStatus?.status === "queued"
                ? "The export is queued. We will email a secure download link when it is ready."
                : csvExportJobStatus?.status === "processing"
                  ? "The export is processing. We will email a secure download link when it is ready."
                  : csvExportJobStatus?.status === "ready"
                    ? csvExportJobStatus.mailStatus === "failed"
                      ? "The CSV is ready. Email delivery failed, so download it here while signed in."
                      : csvExportJobStatus.complete === false
                        ? "The CSV is ready to download. The report is marked incomplete."
                        : "The CSV is ready to download."
                    : csvExportJobStatus?.status === "expired"
                      ? "This CSV has expired. Start a new export from the report."
                      : csvExportJobStatus?.failureCode === "authorization_revoked"
                        ? "The export stopped because the requesting staff access was revoked."
                        : csvExportJobStatus?.failureCode === "row_limit"
                          ? "This report exceeds the supported CSV row limit. Refine the report filters and try again."
                          : "The export failed. You can retry it from the report."}
          </p>
          {csvExportMessage ? <p role="status">{csvExportMessage}</p> : null}
          {(csvExportJobStatus?.status === "queued" ||
            csvExportJobStatus?.status === "processing" ||
            csvExportJobUnavailable) && (
            <button
              type="button"
              onClick={() => void refreshProductSalesCsvExportJob()}
              disabled={csvExportBusy}
            >
              Refresh export status
            </button>
          )}
          {csvExportJobStatus?.status === "ready" ? (
            <button
              type="button"
              onClick={() => void downloadQueuedProductSalesCsv()}
              disabled={csvExportBusy}
            >
              {csvExportBusy ? "Preparing CSV…" : "Download ready CSV"}
            </button>
          ) : null}
        </section>
      ) : null}
      <form method="get" action={adminPath("/product-sales-report")} role="search">
        <label htmlFor="product-sales-date-preset">Date range</label>
        <select
          id="product-sales-date-preset"
          name="datePreset"
          defaultValue={
            search.datePreset ?? (!search.startDate && !search.endDate ? "month_to_date" : "")
          }
        >
          <option value="">Custom range</option>
          {productSalesDatePresetOptions.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <p>
          Presets use the store time zone. Week to date and last week use the store&apos;s
          configured first day of the week. Select Custom range to apply the dates below.
        </p>
        <label htmlFor="product-sales-start-date">From date</label>
        <input
          id="product-sales-start-date"
          type="date"
          name="startDate"
          required
          defaultValue={
            search.datePreset ? report?.startDate : (search.startDate ?? report?.startDate)
          }
        />
        <label htmlFor="product-sales-end-date">Through date</label>
        <input
          id="product-sales-end-date"
          type="date"
          name="endDate"
          required
          defaultValue={search.datePreset ? report?.endDate : (search.endDate ?? report?.endDate)}
        />
        <label htmlFor="product-sales-compare-to">Compare with</label>
        <select
          id="product-sales-compare-to"
          name="compareTo"
          defaultValue={search.compareTo ?? ""}
        >
          <option value="">No comparison</option>
          <option value="previous_period">Previous period</option>
          <option value="previous_year">Previous year</option>
        </select>
        {search.productId ? (
          <input type="hidden" name="productId" value={search.productId} />
        ) : null}
        <input type="hidden" name="groupBy" value={groupBy} />
        {comparisonProductIds.length ? (
          <input type="hidden" name="compareIds" value={JSON.stringify(comparisonProductIds)} />
        ) : null}
        {categoryFilterIds.length ? (
          <>
            <input type="hidden" name="categoryIds" value={JSON.stringify(categoryFilterIds)} />
            <input type="hidden" name="categoryMatch" value={categoryMatch} />
          </>
        ) : null}
        <label htmlFor="product-sales-search">
          {groupBy === "variant" ? "Search product title or SKU" : "Search product title"}
        </label>
        <input id="product-sales-search" name="q" type="search" defaultValue={query} />
        <label htmlFor="product-sales-page-size">Rows per page</label>
        <select id="product-sales-page-size" name="pageSize" defaultValue={String(pageSize)}>
          <option value="10">10</option>
          <option value="25">25</option>
          <option value="50">50</option>
          <option value="100">100</option>
        </select>
        <input type="hidden" name="page" value="1" />
        <button type="submit">Run product sales report</button>
      </form>
      {result.reportUnavailable ? (
        <p role="alert">Product sales report is unavailable. Check the dates and staff access.</p>
      ) : report ? (
        <>
          <p>
            {report.ordersIncluded} eligible orders from {report.startDate} through {report.endDate}{" "}
            ({report.timeZone}). The report uses order placement dates.
          </p>
          {!report.complete ? (
            <p role="alert">
              This report is incomplete. {report.ordersMissingSalesSnapshot} order
              {report.ordersMissingSalesSnapshot === 1 ? " is" : "s are"} missing a complete saved
              product pricing breakdown, and {report.ordersMissingRefundAllocation} order
              {report.ordersMissingRefundAllocation === 1 ? " has" : "s have"} refunds that cannot
              be allocated to products safely.
            </p>
          ) : null}
          <nav aria-label="Product sales report rows">
            <a
              href={currentReportHref({
                startDate: report.startDate,
                endDate: report.endDate,
                productId: search.productId,
                q: query,
                groupBy: "product",
                comparisonProductIds,
                sortBy: sortBy === "sku" || sortBy === "variationsSold" ? "itemsSold" : sortBy,
                direction,
              })}
              aria-current={groupBy === "product" ? "page" : undefined}
            >
              Product totals
            </a>
            <a
              href={currentReportHref({
                startDate: report.startDate,
                endDate: report.endDate,
                productId: search.productId,
                q: query,
                groupBy: "variant",
                comparisonProductIds,
                sortBy: sortBy === "variationsSold" ? "itemsSold" : sortBy,
                direction,
              })}
              aria-current={groupBy === "variant" ? "page" : undefined}
            >
              Variant details
            </a>
          </nav>
          <section aria-labelledby="product-sales-category-filter-heading">
            <h2 id="product-sales-category-filter-heading">Filter by product category</h2>
            <p>
              Category filters use categories directly assigned to products. They narrow report rows
              and selected-product comparison rows. Currency totals above continue to cover the full
              date range.
            </p>
            <form
              method="get"
              action={adminPath("/product-sales-report")}
              aria-label="Filter product sales by categories"
            >
              <input type="hidden" name="startDate" value={report.startDate} />
              <input type="hidden" name="endDate" value={report.endDate} />
              <input type="hidden" name="pageSize" value={pageSize} />
              <input type="hidden" name="page" value="1" />
              {search.datePreset ? (
                <input type="hidden" name="datePreset" value={search.datePreset} />
              ) : null}
              {search.compareTo ? (
                <input type="hidden" name="compareTo" value={search.compareTo} />
              ) : null}
              <input type="hidden" name="groupBy" value={groupBy} />
              <input type="hidden" name="sortBy" value={sortBy} />
              <input type="hidden" name="direction" value={direction} />
              {search.productId ? (
                <input type="hidden" name="productId" value={search.productId} />
              ) : null}
              {query ? <input type="hidden" name="q" value={query} /> : null}
              {comparisonProductIds.length ? (
                <input
                  type="hidden"
                  name="compareIds"
                  value={JSON.stringify(comparisonProductIds)}
                />
              ) : null}
              <label htmlFor="product-sales-category-search">Category name</label>
              <input
                id="product-sales-category-search"
                name="categorySearch"
                type="search"
                maxLength={100}
                defaultValue={search.categorySearch ?? ""}
              />
              <label htmlFor="product-sales-category-match">Match selected categories</label>
              <select
                id="product-sales-category-match"
                name="categoryMatch"
                defaultValue={categoryMatch}
              >
                <option value="all">All selected categories</option>
                <option value="any">Any selected category</option>
              </select>
              <button type="submit">Search categories</button>
              {categoryPickerUnavailable ? (
                <p role="alert">
                  Category filter options are unavailable. The current report remains available.
                </p>
              ) : null}
              {categoryPicker ? (
                <fieldset>
                  <legend>Categories to include</legend>
                  {[
                    ...categoryPicker.selected,
                    ...categoryPicker.items.filter(
                      ({ id }) => !categoryPicker.selected.some((selected) => selected.id === id),
                    ),
                  ].map(({ id, name }) => (
                    <label key={id}>
                      <input
                        type="checkbox"
                        name="categoryIds"
                        value={id}
                        defaultChecked={categoryFilterIds.includes(id)}
                        disabled={
                          !categoryFilterIds.includes(id) &&
                          categoryFilterIds.length >= productCategoryFilterLimit
                        }
                      />
                      {name}
                    </label>
                  ))}
                  {categoryPicker.missingSelectedIds.map((id) => (
                    <label key={id}>
                      <input
                        type="checkbox"
                        name="categoryIds"
                        value={id}
                        defaultChecked
                        aria-label={`Unavailable category ${id}`}
                      />
                      Unavailable category ({id})
                    </label>
                  ))}
                  {categoryPicker.items.length === 0 && search.categorySearch ? (
                    <p role="status">No categories match this name.</p>
                  ) : null}
                  <button type="submit">Apply category filters</button>
                </fieldset>
              ) : null}
              {categoryPicker?.nextCursor ? (
                <a
                  href={`${adminPath("/product-sales-report")}?${new URLSearchParams({
                    startDate: report.startDate,
                    endDate: report.endDate,
                    ...(search.datePreset ? { datePreset: search.datePreset } : null),
                    ...(search.compareTo ? { compareTo: search.compareTo } : null),
                    groupBy,
                    categoryPickerCursor: categoryPicker.nextCursor,
                    ...(search.categorySearch ? { categorySearch: search.categorySearch } : null),
                    ...(search.productId ? { productId: search.productId } : null),
                    ...(query ? { q: query } : null),
                    sortBy,
                    direction,
                    ...(comparisonProductIds.length
                      ? { compareIds: JSON.stringify(comparisonProductIds) }
                      : null),
                    ...(categoryFilterIds.length
                      ? { categoryIds: JSON.stringify(categoryFilterIds), categoryMatch }
                      : null),
                  })}`}
                >
                  More matching categories
                </a>
              ) : null}
            </form>
            {categoryFilterIds.length ? (
              <p role="status">
                Filtering to {categoryFilterIds.length} selected categor
                {categoryFilterIds.length === 1 ? "y" : "ies"} using {categoryMatch} matching.{" "}
                <a
                  href={reportHref({
                    startDate: report.startDate,
                    endDate: report.endDate,
                    datePreset: search.datePreset,
                    compareTo: search.compareTo,
                    productId: search.productId,
                    q: query,
                    groupBy,
                    comparisonProductIds,
                    sortBy,
                    direction,
                  })}
                >
                  Clear category filters
                </a>
              </p>
            ) : null}
          </section>
          <button
            type="button"
            onClick={() => void exportProductSalesCsv()}
            disabled={csvExportBusy}
          >
            {csvExportBusy ? "Preparing CSV…" : "Download product sales CSV"}
          </button>
          {csvExportMessage ? <p role="status">{csvExportMessage}</p> : null}
          {groupBy === "product" ? (
            <section aria-labelledby="product-sales-comparison-picker-heading">
              <h2 id="product-sales-comparison-picker-heading">Compare products</h2>
              <p>
                Choose up to {productComparisonLimit} products. Sales remain separated by currency.
                Products with no matching sales remain selected and are identified below.
              </p>
              <form method="get" action={adminPath("/product-sales-report")}>
                <input type="hidden" name="startDate" value={report.startDate} />
                <input type="hidden" name="endDate" value={report.endDate} />
                <input type="hidden" name="pageSize" value={pageSize} />
                <input type="hidden" name="page" value={currentPage} />
                {search.datePreset ? (
                  <input type="hidden" name="datePreset" value={search.datePreset} />
                ) : null}
                {search.compareTo ? (
                  <input type="hidden" name="compareTo" value={search.compareTo} />
                ) : null}
                <input type="hidden" name="groupBy" value="product" />
                <input type="hidden" name="sortBy" value={sortBy} />
                <input type="hidden" name="direction" value={direction} />
                {search.productId ? (
                  <input type="hidden" name="productId" value={search.productId} />
                ) : null}
                {query ? <input type="hidden" name="q" value={query} /> : null}
                {categoryFilterIds.length ? (
                  <>
                    <input
                      type="hidden"
                      name="categoryIds"
                      value={JSON.stringify(categoryFilterIds)}
                    />
                    <input type="hidden" name="categoryMatch" value={categoryMatch} />
                  </>
                ) : null}
                <label htmlFor="product-sales-comparison-search">Product name</label>
                <input
                  id="product-sales-comparison-search"
                  name="productSearch"
                  type="search"
                  maxLength={100}
                  defaultValue={search.productSearch ?? ""}
                />
                <button type="submit">Search products</button>
                {productPickerUnavailable ? (
                  <p role="alert">
                    Product comparison options are unavailable. The current sales report remains
                    available.
                  </p>
                ) : null}
                {productPicker ? (
                  <fieldset>
                    <legend>Products to compare</legend>
                    {[
                      ...productPicker.selected,
                      ...productPicker.items.filter(
                        ({ id }) => !productPicker.selected.some((selected) => selected.id === id),
                      ),
                    ].map(({ id, name }) => (
                      <label key={id}>
                        <input
                          type="checkbox"
                          name="compareIds"
                          value={id}
                          defaultChecked={comparisonProductIds.includes(id)}
                          disabled={
                            !comparisonProductIds.includes(id) &&
                            comparisonProductIds.length >= productComparisonLimit
                          }
                        />
                        {name}
                      </label>
                    ))}
                    {productPicker.missingSelectedIds.map((id) => (
                      <label key={id}>
                        <input
                          type="checkbox"
                          name="compareIds"
                          value={id}
                          defaultChecked
                          aria-label={`Unavailable product ${id}`}
                        />
                        Unavailable product ({id})
                      </label>
                    ))}
                    {productPicker.items.length === 0 && search.productSearch ? (
                      <p role="status">No products match this name.</p>
                    ) : null}
                    <button type="submit">Apply product comparison</button>
                  </fieldset>
                ) : null}
              </form>
              {productPicker?.nextCursor ? (
                <a
                  href={`${adminPath("/product-sales-report")}?${new URLSearchParams({
                    startDate: report.startDate,
                    endDate: report.endDate,
                    ...(search.datePreset ? { datePreset: search.datePreset } : null),
                    ...(search.compareTo ? { compareTo: search.compareTo } : null),
                    groupBy: "product",
                    productPickerCursor: productPicker.nextCursor,
                    ...(search.productSearch ? { productSearch: search.productSearch } : null),
                    ...(search.productId ? { productId: search.productId } : null),
                    ...(query ? { q: query } : null),
                    sortBy,
                    direction,
                    ...(comparisonProductIds.length
                      ? { compareIds: JSON.stringify(comparisonProductIds) }
                      : null),
                    ...(categoryFilterIds.length
                      ? { categoryIds: JSON.stringify(categoryFilterIds), categoryMatch }
                      : null),
                  })}`}
                >
                  More matching products
                </a>
              ) : null}
            </section>
          ) : null}
          {productReport && comparisonProductIds.length > 0 ? (
            <section aria-labelledby="product-sales-comparison-heading">
              <h2 id="product-sales-comparison-heading">Selected product comparison</h2>
              <p>
                Comparing {comparisonProductIds.length} selected product
                {comparisonProductIds.length === 1 ? "" : "s"}. Currency totals stay in separate
                rows. Products without matching sales have no comparison row.
              </p>
              {productPicker?.missingSelectedIds.length ? (
                <p role="status">
                  Unavailable selected product IDs: {productPicker.missingSelectedIds.join(", ")}.
                </p>
              ) : null}
              {productReport.comparisonItems.length > 0 ? (
                <AdminDataTable
                  caption="Selected product sales by currency"
                  rows={productReport.comparisonItems}
                  getRowId={(row) => `${row.productId ?? "unlinked"}:${row.currency}`}
                  columns={[
                    {
                      id: "product",
                      label: "Product",
                      render: (row) =>
                        renderProductSalesTitle(
                          row.productId,
                          row.productTitle,
                          productReport,
                          categoryFilterIds,
                          categoryMatch,
                          search.datePreset,
                          search.compareTo,
                        ),
                    },
                    { id: "currency", label: "Currency", render: (row) => row.currency },
                    { id: "itemsSold", label: "Units sold", render: (row) => row.itemsSold },
                    {
                      id: "netSales",
                      label: "Net sales",
                      render: (row) =>
                        formatMoney({ amount: row.netSales, currency: row.currency }),
                    },
                    { id: "orders", label: "Orders", render: (row) => row.orders },
                    {
                      id: "variationsSold",
                      label: "Variations sold",
                      render: (row) => row.variationsSold,
                    },
                  ]}
                />
              ) : (
                <p role="status">No selected products had sales in this date range.</p>
              )}
              {productPicker && productPicker.missingSelectedIds.length === 0 ? (
                <p>
                  Selected products with no{" "}
                  {categoryFilterIds.length
                    ? " matching sales under the active category filter: "
                    : " sales in this date range: "}
                  {productPicker.selected
                    .filter(
                      ({ id }) =>
                        !productReport.comparisonItems.some((item) => item.productId === id),
                    )
                    .map(({ name }) => name)
                    .join(", ") || "none"}
                  .
                </p>
              ) : null}
            </section>
          ) : null}
          <h2>Sales totals by currency</h2>
          <p>
            Sales totals cover the full date range and are not narrowed by the exact product filter
            or product search.
          </p>
          {search.productId ? (
            <p role="status">
              Product rows are filtered to product ID {search.productId}.{" "}
              <a
                href={currentReportHref({
                  startDate: report.startDate,
                  endDate: report.endDate,
                  comparisonProductIds,
                  q: query,
                  groupBy,
                  sortBy,
                  direction,
                })}
              >
                Clear exact product filter
              </a>
            </p>
          ) : null}
          {report.totalsByCurrency.length > 0 ? (
            <ul aria-label="Product sales totals by currency">
              {report.totalsByCurrency.map(({ currency, itemsSold, netSales, orders }) => (
                <li key={currency}>
                  {currency}: {itemsSold} units, {formatMoney({ amount: netSales, currency })} net
                  sales across {orders} orders
                </li>
              ))}
            </ul>
          ) : (
            <p role="status">No eligible product sales were found for these dates.</p>
          )}
          {periodComparison ? (
            <section aria-labelledby="product-sales-period-comparison-heading">
              <h2 id="product-sales-period-comparison-heading">Period comparison</h2>
              {periodComparison.reportUnavailable || !periodComparison.report ? (
                <p role="alert">
                  The{" "}
                  {periodComparison.compareTo === "previous_year"
                    ? "previous-year"
                    : "previous-period"}{" "}
                  comparison is unavailable. Current-period product sales remain available.
                </p>
              ) : (
                <>
                  <p>
                    Comparing whole-store totals for {report.startDate} through {report.endDate}{" "}
                    with {periodComparison.startDate} through {periodComparison.endDate}. Counts
                    combine currencies; net sales remain separate by currency. Filters and search do
                    not change these summary totals.
                  </p>
                  {!periodComparison.report.complete ? (
                    <p role="alert">
                      Comparison totals may be incomplete.{" "}
                      {periodComparison.report.ordersMissingSalesSnapshot} order
                      {periodComparison.report.ordersMissingSalesSnapshot === 1
                        ? " is"
                        : "s are"}{" "}
                      missing a complete saved product pricing breakdown, and{" "}
                      {periodComparison.report.ordersMissingRefundAllocation} order
                      {periodComparison.report.ordersMissingRefundAllocation === 1
                        ? " has"
                        : "s have"}{" "}
                      refunds that cannot be allocated to products safely.
                    </p>
                  ) : null}
                  <div className="cms-commerce-summary-grid">
                    {summaryMetrics.map((metric) => (
                      <article className="cms-commerce-summary-card" key={metric.id}>
                        <h3>
                          {metric.label}
                          {metric.currency ? ` (${metric.currency})` : ""}
                        </h3>
                        <dl>
                          <div>
                            <dt>Current period</dt>
                            <dd>
                              {formatProductSalesMetricValue(metric.current, metric.currency)}
                            </dd>
                          </div>
                          {metric.comparison !== null ? (
                            <div>
                              <dt>Comparison period</dt>
                              <dd>
                                {formatProductSalesMetricValue(metric.comparison, metric.currency)}
                              </dd>
                            </div>
                          ) : null}
                        </dl>
                        {metric.change.status === "calculated" ? (
                          <p>
                            Change from comparison period{" "}
                            <strong>{formatProductSalesMetricChange(metric.change.ratio)}</strong>
                          </p>
                        ) : metric.change.status === "new" ? (
                          <p>New in current period</p>
                        ) : null}
                      </article>
                    ))}
                  </div>
                  {summaryMetrics.some((metric) => metric.change.status === "incomplete") ? (
                    <p role="status">
                      Percentage changes are hidden because one or both periods are incomplete.
                    </p>
                  ) : null}
                </>
              )}
            </section>
          ) : null}
          <SalesReportChart
            current={report}
            {...(periodComparison?.report ? { comparison: periodComparison.report } : null)}
            title={variationChartSegments ? "Variation sales trends" : "Product sales trends"}
            description={
              variationChartSegments
                ? "The selected product, category, search, and period filters apply to each sold variation."
                : "Product, category, search, and selected-product filters apply to the chart."
            }
            variants={variationChartSegments}
            products={
              comparisonProductIds.length > 1
                ? (productPicker?.selected ?? []).map(({ id, name }) => ({ id, title: name }))
                : []
            }
          />
          <nav aria-label="Product sales report sorting">
            {reportSortFields.map((field) => {
              if (groupBy === "product" ? field === "sku" : field === "variationsSold") {
                return null;
              }
              const defaultDirection =
                field === "product" || (field === "sku" && groupBy === "variant") ? "asc" : "desc";
              const currentDirection =
                search.direction ??
                (sortBy === "product" || (sortBy === "sku" && groupBy === "variant")
                  ? "asc"
                  : "desc");
              const direction =
                field === sortBy ? (currentDirection === "asc" ? "desc" : "asc") : defaultDirection;
              const labels: Record<SortBy, string> = {
                product: "Product",
                sku: "SKU",
                itemsSold: "Units sold",
                netSales: "Net sales",
                orders: "Orders",
                variationsSold: "Variations sold",
              };
              const label = labels[field];
              return (
                <a
                  key={field}
                  href={currentReportHref({
                    startDate: report.startDate,
                    endDate: report.endDate,
                    productId: search.productId,
                    q: query,
                    groupBy,
                    comparisonProductIds,
                    sortBy: field,
                    direction,
                  })}
                  aria-current={field === sortBy ? "page" : undefined}
                >
                  Sort by {label}
                </a>
              );
            })}
          </nav>
          {report.groupBy === "product" ? (
            <form
              method="get"
              action={adminPath("/product-sales-report")}
              aria-label="Select product report rows for comparison"
            >
              <input type="hidden" name="startDate" value={report.startDate} />
              <input type="hidden" name="endDate" value={report.endDate} />
              {search.datePreset ? (
                <input type="hidden" name="datePreset" value={search.datePreset} />
              ) : null}
              {search.compareTo ? (
                <input type="hidden" name="compareTo" value={search.compareTo} />
              ) : null}
              <input type="hidden" name="groupBy" value="product" />
              <input type="hidden" name="sortBy" value={sortBy} />
              <input type="hidden" name="direction" value={direction} />
              <input type="hidden" name="pageSize" value={pageSize} />
              {search.page !== undefined ? (
                <input type="hidden" name="page" value={search.page} />
              ) : null}
              {search.cursor ? <input type="hidden" name="cursor" value={search.cursor} /> : null}
              {search.productId ? (
                <input type="hidden" name="productId" value={search.productId} />
              ) : null}
              {query ? <input type="hidden" name="q" value={query} /> : null}
              {categoryFilterIds.length ? (
                <>
                  <input
                    type="hidden"
                    name="categoryIds"
                    value={JSON.stringify(categoryFilterIds)}
                  />
                  <input type="hidden" name="categoryMatch" value={categoryMatch} />
                </>
              ) : null}
              {search.productSearch ? (
                <input type="hidden" name="productSearch" value={search.productSearch} />
              ) : null}
              {search.productPickerCursor ? (
                <input
                  type="hidden"
                  name="productPickerCursor"
                  value={search.productPickerCursor}
                />
              ) : null}
              {comparisonProductIdsOutsidePage.map((productId) => (
                <input key={productId} type="hidden" name="compareIds" value={productId} />
              ))}
              <p>Select up to {productComparisonLimit} products from these rows.</p>
              <p>
                Stock columns show current inventory for active variants, independent of the sales
                date range. Quantity is summed only when every active variant tracks stock; mixed
                tracking has no combined quantity. Product status is in stock when any active
                variant is in stock, on backorder when none are in stock but one allows backorders,
                and out of stock when all active variants are out of stock.
              </p>
              <AdminDataTable
                caption="Product sales by currency"
                rows={report.items}
                getRowId={(row) => `${row.productId ?? "unlinked"}:${row.currency}`}
                columns={[
                  {
                    id: "compare",
                    label: "Compare",
                    render: (row) => {
                      if (
                        !row.productId ||
                        !firstProductSelectionRowIds.has(`${row.productId}:${row.currency}`)
                      ) {
                        return null;
                      }
                      const selected = comparisonProductIds.includes(row.productId);
                      return (
                        <input
                          type="checkbox"
                          name="compareIds"
                          value={row.productId}
                          defaultChecked={selected}
                          disabled={
                            !selected && comparisonProductIds.length >= productComparisonLimit
                          }
                          aria-label={`Select ${row.productTitle} for comparison`}
                        />
                      );
                    },
                  },
                  {
                    id: "product",
                    label: "Product",
                    render: (row) =>
                      renderProductSalesTitle(
                        row.productId,
                        row.productTitle,
                        report,
                        categoryFilterIds,
                        categoryMatch,
                        search.datePreset,
                        search.compareTo,
                      ),
                  },
                  {
                    id: "categories",
                    label: "Categories",
                    render: (row) =>
                      renderProductCategories(
                        row.categories,
                        report,
                        search.datePreset || undefined,
                        search.compareTo,
                      ),
                  },
                  { id: "currency", label: "Currency", render: (row) => row.currency },
                  { id: "itemsSold", label: "Units sold", render: (row) => row.itemsSold },
                  {
                    id: "netSales",
                    label: "Net sales",
                    render: (row) => formatMoney({ amount: row.netSales, currency: row.currency }),
                  },
                  { id: "orders", label: "Orders", render: (row) => row.orders },
                  {
                    id: "stockStatus",
                    label: "Current stock status",
                    render: (row) => productStockStatusLabel(row.stockStatus),
                  },
                  {
                    id: "stockQuantity",
                    label: "Current stock quantity",
                    render: (row) => productStockQuantityLabel(row.stockState, row.stockQuantity),
                  },
                  {
                    id: "variationsSold",
                    label: "Variations sold",
                    render: (row) => row.variationsSold,
                  },
                ]}
              />
              <button type="submit">Compare selected products</button>
            </form>
          ) : (
            <AdminDataTable
              caption="Product variant sales by currency"
              rows={report.items}
              getRowId={(row) => `${row.variantId}:${row.currency}`}
              columns={[
                {
                  id: "product",
                  label: "Product",
                  render: (row) => (
                    <>
                      <span>
                        {renderProductSalesTitle(
                          row.productId,
                          row.productTitle,
                          report,
                          categoryFilterIds,
                          categoryMatch,
                          search.datePreset,
                          search.compareTo,
                        )}
                      </span>
                      <span>{row.sku ?? "No current SKU"}</span>
                    </>
                  ),
                },
                {
                  id: "categories",
                  label: "Categories",
                  render: (row) =>
                    renderProductCategories(
                      row.categories,
                      report,
                      search.datePreset || undefined,
                      search.compareTo,
                    ),
                },
                {
                  id: "stockStatus",
                  label: "Status",
                  render: (row) =>
                    row.stockState === "unavailable" || row.stockStatus === null
                      ? "Unavailable"
                      : row.stockStatus === "in_stock"
                        ? "In stock"
                        : row.stockStatus === "out_of_stock"
                          ? "Out of stock"
                          : "On backorder",
                },
                {
                  id: "stockQuantity",
                  label: "Stock",
                  render: (row) =>
                    row.stockState === "tracked"
                      ? (row.stockQuantity ?? "Unavailable")
                      : row.stockState === "untracked"
                        ? "Not tracked"
                        : "Unavailable",
                },
                { id: "currency", label: "Currency", render: (row) => row.currency },
                { id: "itemsSold", label: "Units sold", render: (row) => row.itemsSold },
                {
                  id: "netSales",
                  label: "Net sales",
                  render: (row) => formatMoney({ amount: row.netSales, currency: row.currency }),
                },
                { id: "orders", label: "Orders", render: (row) => row.orders },
              ]}
            />
          )}
          {report.items.length === 0 ? (
            <p role="status">
              No {groupBy === "product" ? "products" : "product variants"} match this report and its
              active filters.
            </p>
          ) : null}
          {totalItems > 0 ? (
            <>
              <p role="status">
                {currentPageOutOfRange
                  ? `Page ${currentPage} of ${totalPages}. No rows shown. ${totalItems} matching rows.`
                  : `Page ${currentPage} of ${totalPages}. Showing ${pageOffset + 1} to ${Math.min(pageOffset + report.items.length, totalItems)} of ${totalItems} rows.`}
              </p>
              <form
                method="get"
                action={adminPath("/product-sales-report")}
                aria-label="Go to product report page"
              >
                <input type="hidden" name="startDate" value={report.startDate} />
                <input type="hidden" name="endDate" value={report.endDate} />
                {search.datePreset ? (
                  <input type="hidden" name="datePreset" value={search.datePreset} />
                ) : null}
                {search.compareTo ? (
                  <input type="hidden" name="compareTo" value={search.compareTo} />
                ) : null}
                {search.productId ? (
                  <input type="hidden" name="productId" value={search.productId} />
                ) : null}
                {query ? <input type="hidden" name="q" value={query} /> : null}
                {groupBy !== "variant" ? (
                  <input type="hidden" name="groupBy" value={groupBy} />
                ) : null}
                {comparisonProductIds.length ? (
                  <input
                    type="hidden"
                    name="compareIds"
                    value={JSON.stringify(comparisonProductIds)}
                  />
                ) : null}
                {categoryFilterIds.length ? (
                  <>
                    <input
                      type="hidden"
                      name="categoryIds"
                      value={JSON.stringify(categoryFilterIds)}
                    />
                    <input type="hidden" name="categoryMatch" value={categoryMatch} />
                  </>
                ) : null}
                <input type="hidden" name="sortBy" value={sortBy} />
                <input type="hidden" name="direction" value={direction} />
                <input type="hidden" name="pageSize" value={pageSize} />
                <label htmlFor="product-sales-page-number">Go to page</label>
                <input
                  id="product-sales-page-number"
                  name="page"
                  type="number"
                  min={1}
                  max={totalPages}
                  defaultValue={Math.min(currentPage, totalPages)}
                  required
                />
                <button type="submit">Go to page</button>
              </form>
              <nav aria-label="Product sales report pagination">
                {currentPage > 1 ? (
                  <a
                    href={currentReportHref({
                      startDate: report.startDate,
                      endDate: report.endDate,
                      productId: search.productId,
                      q: query,
                      groupBy,
                      comparisonProductIds,
                      page: currentPageOutOfRange ? totalPages : currentPage - 1,
                      sortBy,
                      direction,
                    })}
                  >
                    Previous page
                  </a>
                ) : (
                  <span aria-disabled="true">Previous page</span>
                )}
                {report.nextCursor && !currentPageOutOfRange ? (
                  <a
                    href={currentReportHref({
                      startDate: report.startDate,
                      endDate: report.endDate,
                      productId: search.productId,
                      q: query,
                      groupBy,
                      comparisonProductIds,
                      page: currentPage + 1,
                      sortBy,
                      direction,
                    })}
                  >
                    Next page
                  </a>
                ) : (
                  <span aria-disabled="true">Next page</span>
                )}
              </nav>
            </>
          ) : null}
          <p>
            Product totals group sales by the current product relation and currency. Orders are
            counted once per product, and variations sold counts distinct variants with sales in
            this period. Variants without a current product relation appear together as unlinked
            variants. Variant rows remain available for SKU detail. Refunds still use the original
            order placement date, and CSV export remains limited to variant rows with a 5,000-row
            cap. Categories show current direct product assignments. Each category links to the
            existing category sales report with the same date range. Refund-date adjustments,
            product-level stock aggregation, period charts, table-row selection, and historical
            catalog snapshots remain outside this report. Product comparisons use a separate catalog
            search picker.
          </p>
        </>
      ) : (
        <p role="status">Choose a date range to run the product sales report.</p>
      )}
    </main>
  );

  return canRead ? <AdminShell>{content}</AdminShell> : content;
}
