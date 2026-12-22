import { cmsCheckoutRequest } from "./checkout-host.ts";
import { getCategorySalesComparisonDateRange } from "./sales-report-date-comparison.ts";
import type {
  CategorySalesPeriodComparison,
  SalesReportDatePreset,
} from "./sales-report-date-comparison.ts";
import { getCategorySalesPeriodComparisonIds } from "./category-sales-report-period-comparison.ts";
import { z } from "zod";

const categorySalesReportItemSchema = z.object({
  categoryId: z.string().min(1),
  categoryName: z.string().min(1),
  currency: z.string().regex(/^[A-Z]{3}$/),
  products: z.int().nonnegative(),
  itemsSold: z.int().nonnegative(),
  netSales: z.int().nonnegative(),
  orders: z.int().nonnegative(),
});
const categorySalesReportSchema = z.object({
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
    .default(1),
  dateBasis: z.literal("order_placement"),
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
    .optional()
    .default([]),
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
    .optional()
    .default([]),
  items: z.array(categorySalesReportItemSchema),
  totalItems: z.int().nonnegative(),
  comparisonItems: z.array(categorySalesReportItemSchema),
  nextCursor: z.string().nullable(),
});
export type CategorySalesReport = z.infer<typeof categorySalesReportSchema>;
const categorySalesPickerOptionSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
});
const categorySalesPickerSchema = z.object({
  items: z.array(categorySalesPickerOptionSchema),
  selected: z.array(categorySalesPickerOptionSchema),
  missingSelectedIds: z.array(z.string().min(1)),
  nextCursor: z.string().nullable(),
});
export type CategorySalesPicker = z.infer<typeof categorySalesPickerSchema>;

type SortBy = "category" | "products" | "itemsSold" | "netSales" | "orders";
type Direction = "asc" | "desc";
type CategorySalesReportRequestInput = {
  startDate: string;
  endDate: string;
  search?: string;
  categoryId?: string;
  comparisonCategoryIds?: ReadonlyArray<string>;
  cursor?: string;
  sortBy: SortBy;
  direction?: Direction;
  limit?: number;
};
type CategorySalesReportRequester = (
  request: Request,
  input: CategorySalesReportRequestInput,
) => Promise<Response>;
type CategorySalesPickerRequestInput = {
  search?: string;
  cursor?: string;
  selectedCategoryIds?: ReadonlyArray<string>;
};
type CategorySalesPickerRequester = (
  request: Request,
  input: CategorySalesPickerRequestInput,
) => Promise<Response>;

const requestCategorySalesReport: CategorySalesReportRequester = (request, input) =>
  cmsCheckoutRequest(request, "tancommerceGetCategorySalesReport", input);
const requestCategorySalesPicker: CategorySalesPickerRequester = (request, input) =>
  cmsCheckoutRequest(request, "tancommerceSearchCategorySalesReportCategories", input);

export async function loadCategorySalesReport(
  request: Request,
  input: {
    startDate?: string;
    endDate?: string;
    compareTo?: CategorySalesPeriodComparison;
    datePreset?: SalesReportDatePreset;
    q?: string;
    categoryId?: string;
    selectedCategoryIds?: ReadonlyArray<string>;
    categorySearch?: string;
    categoryPickerCursor?: string;
    page?: number;
    limit?: number;
    cursor?: string;
    sortBy: SortBy;
    direction?: Direction;
  },
  reportRequester: CategorySalesReportRequester = requestCategorySalesReport,
  categoryPickerRequester: CategorySalesPickerRequester = requestCategorySalesPicker,
) {
  if (!input.startDate && !input.endDate) {
    return {
      report: null,
      reportUnavailable: false,
      categoryPicker: null,
      categoryPickerUnavailable: false,
      periodComparison: null,
    };
  }
  if (!input.startDate || !input.endDate) {
    return {
      report: null,
      reportUnavailable: true,
      categoryPicker: null,
      categoryPickerUnavailable: false,
      periodComparison: null,
    };
  }

  const makeRequest = async (
    dateRange: { startDate: string; endDate: string },
    options: {
      includeCurrentFilters?: boolean;
      comparisonCategoryIds?: ReadonlyArray<string>;
    } = {},
  ) => {
    try {
      const response = await reportRequester(request, {
        startDate: dateRange.startDate,
        endDate: dateRange.endDate,
        ...(options.includeCurrentFilters && input.q ? { search: input.q } : null),
        ...(options.includeCurrentFilters && input.categoryId
          ? { categoryId: input.categoryId }
          : null),
        ...(options.includeCurrentFilters && (input.page !== undefined || input.cursor)
          ? {
              cursor:
                input.page === undefined
                  ? input.cursor
                  : String((input.page - 1) * (input.limit ?? 25)),
            }
          : null),
        ...(options.comparisonCategoryIds?.length
          ? { comparisonCategoryIds: [...options.comparisonCategoryIds] }
          : options.includeCurrentFilters
            ? input.selectedCategoryIds?.length
              ? { comparisonCategoryIds: [...input.selectedCategoryIds] }
              : input.compareTo && input.categoryId
                ? { comparisonCategoryIds: [input.categoryId] }
                : null
            : null),
        sortBy: input.sortBy,
        ...(options.includeCurrentFilters && input.direction
          ? { direction: input.direction }
          : null),
        limit: input.limit ?? 25,
      });
      if (!response.ok) {
        return { report: null, reportUnavailable: true };
      }
      const body: unknown = await response.json();
      const parsed = z.object({ result: categorySalesReportSchema }).safeParse(body);
      return parsed.success
        ? { report: parsed.data.result, reportUnavailable: false }
        : { report: null, reportUnavailable: true };
    } catch {
      return { report: null, reportUnavailable: true };
    }
  };

  const currentPromise = makeRequest(
    { startDate: input.startDate, endDate: input.endDate },
    { includeCurrentFilters: true },
  );
  const categoryPickerRequested = Boolean(
    input.categorySearch || input.selectedCategoryIds?.length,
  );
  const categoryPickerPromise = categoryPickerRequested
    ? (async () => {
        try {
          const response = await categoryPickerRequester(request, {
            ...(input.categorySearch ? { search: input.categorySearch } : null),
            ...(input.categoryPickerCursor ? { cursor: input.categoryPickerCursor } : null),
            ...(input.selectedCategoryIds?.length
              ? { selectedCategoryIds: [...input.selectedCategoryIds] }
              : null),
          });
          if (!response.ok) {
            return { categoryPicker: null, categoryPickerUnavailable: true };
          }
          const body: unknown = await response.json();
          const parsed = z.object({ result: categorySalesPickerSchema }).safeParse(body);
          return parsed.success
            ? { categoryPicker: parsed.data.result, categoryPickerUnavailable: false }
            : { categoryPicker: null, categoryPickerUnavailable: true };
        } catch {
          return { categoryPicker: null, categoryPickerUnavailable: true };
        }
      })()
    : Promise.resolve({ categoryPicker: null, categoryPickerUnavailable: false });
  const [current, categoryPicker] = await Promise.all([currentPromise, categoryPickerPromise]);
  if (!input.compareTo) {
    return { ...current, ...categoryPicker, periodComparison: null };
  }
  const previousRange = getCategorySalesComparisonDateRange(
    { startDate: input.startDate, endDate: input.endDate },
    input.compareTo,
    input.datePreset,
  );
  if (!previousRange) {
    return {
      ...current,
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
  const selectedCategoryIds = input.selectedCategoryIds ?? [];
  const requestedCategoryIds =
    selectedCategoryIds.length > 0
      ? selectedCategoryIds
      : input.categoryId
        ? [input.categoryId]
        : [];
  const comparisonCategoryIds = getCategorySalesPeriodComparisonIds(
    requestedCategoryIds.length > 0
      ? (current.report?.comparisonItems ?? [])
      : (current.report?.items ?? []),
    requestedCategoryIds,
  );
  const previous = await makeRequest(previousRange, { comparisonCategoryIds });
  return {
    ...current,
    ...categoryPicker,
    periodComparison: {
      compareTo: input.compareTo,
      ...previousRange,
      ...previous,
    },
  };
}
