import { cmsCheckoutRequest } from "./checkout-host.ts";
import { getCategorySalesComparisonDateRange } from "./category-sales-report-date-comparison.ts";
import type { CategorySalesPeriodComparison } from "./category-sales-report-date-comparison.ts";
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
  items: z.array(categorySalesReportItemSchema),
  comparisonItems: z.array(categorySalesReportItemSchema),
  nextCursor: z.string().nullable(),
});
export type CategorySalesReport = z.infer<typeof categorySalesReportSchema>;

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
  limit: number;
};
type CategorySalesReportRequester = (
  request: Request,
  input: CategorySalesReportRequestInput,
) => Promise<Response>;

const requestCategorySalesReport: CategorySalesReportRequester = (request, input) =>
  cmsCheckoutRequest(request, "tancommerceGetCategorySalesReport", input);

export async function loadCategorySalesReport(
  request: Request,
  input: {
    startDate?: string;
    endDate?: string;
    compareTo?: CategorySalesPeriodComparison;
    q?: string;
    categoryId?: string;
    selectedCategoryIds?: ReadonlyArray<string>;
    cursor?: string;
    sortBy: SortBy;
    direction?: Direction;
  },
  reportRequester: CategorySalesReportRequester = requestCategorySalesReport,
) {
  if (!input.startDate && !input.endDate) {
    return { report: null, reportUnavailable: false, periodComparison: null };
  }
  if (!input.startDate || !input.endDate) {
    return { report: null, reportUnavailable: true, periodComparison: null };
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
        ...(options.includeCurrentFilters && input.cursor ? { cursor: input.cursor } : null),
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
        limit: 20,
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

  const current = await makeRequest(
    { startDate: input.startDate, endDate: input.endDate },
    { includeCurrentFilters: true },
  );
  if (!input.compareTo) {
    return { ...current, periodComparison: null };
  }
  const previousRange = getCategorySalesComparisonDateRange(
    { startDate: input.startDate, endDate: input.endDate },
    input.compareTo,
  );
  if (!previousRange) {
    return {
      ...current,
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
    periodComparison: {
      compareTo: input.compareTo,
      ...previousRange,
      ...previous,
    },
  };
}
