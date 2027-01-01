import { describe, expect, it } from "vite-plus/test";
import {
  getSalesReportComparisonDateRange,
  getCategorySalesComparisonDateRange,
} from "../src/sales-report-date-comparison.ts";

describe("getCategorySalesComparisonDateRange", () => {
  it("uses an equal-length immediately preceding range", () => {
    expect(
      getCategorySalesComparisonDateRange(
        { startDate: "2026-12-01", endDate: "2026-12-15" },
        "previous_period",
      ),
    ).toEqual({ startDate: "2026-11-16", endDate: "2026-11-30" });
  });

  it("shifts each selected boundary to the corresponding date in the prior year", () => {
    expect(
      getCategorySalesComparisonDateRange(
        { startDate: "2026-02-28", endDate: "2026-03-02" },
        "previous_year",
      ),
    ).toEqual({ startDate: "2025-02-28", endDate: "2025-03-02" });
  });

  it("clamps a previous-year leap-day boundary to the final day of February", () => {
    expect(
      getCategorySalesComparisonDateRange(
        { startDate: "2024-02-29", endDate: "2024-02-29" },
        "previous_year",
      ),
    ).toEqual({ startDate: "2023-02-28", endDate: "2023-02-28" });
  });

  it("returns no comparison range for invalid or reversed dates", () => {
    expect(
      getCategorySalesComparisonDateRange(
        { startDate: "2026-02-30", endDate: "2026-03-02" },
        "previous_period",
      ),
    ).toBeNull();
    expect(
      getCategorySalesComparisonDateRange(
        { startDate: "2026-03-02", endDate: "2026-03-01" },
        "previous_year",
      ),
    ).toBeNull();
  });

  it("uses the elapsed week-to-date window in the preceding week", () => {
    expect(
      getSalesReportComparisonDateRange(
        { startDate: "2026-12-21", endDate: "2026-12-22" },
        "previous_period",
        "week_to_date",
      ),
    ).toEqual({ startDate: "2026-12-14", endDate: "2026-12-15" });
  });

  it("uses the elapsed month-to-date window in the preceding calendar month", () => {
    expect(
      getSalesReportComparisonDateRange(
        { startDate: "2026-12-01", endDate: "2026-12-22" },
        "previous_period",
        "month_to_date",
      ),
    ).toEqual({ startDate: "2026-11-01", endDate: "2026-11-22" });
  });

  it("uses the elapsed quarter-to-date window in the preceding calendar quarter", () => {
    expect(
      getSalesReportComparisonDateRange(
        { startDate: "2026-10-01", endDate: "2026-12-22" },
        "previous_period",
        "quarter_to_date",
      ),
    ).toEqual({ startDate: "2026-07-01", endDate: "2026-09-22" });
  });

  it("shifts year-to-date and today presets to their previous-period windows", () => {
    expect(
      getSalesReportComparisonDateRange(
        { startDate: "2026-01-01", endDate: "2026-12-22" },
        "previous_period",
        "year_to_date",
      ),
    ).toEqual({ startDate: "2025-01-01", endDate: "2025-12-22" });
    expect(
      getSalesReportComparisonDateRange(
        { startDate: "2026-12-22", endDate: "2026-12-22" },
        "previous_period",
        "today",
      ),
    ).toEqual({ startDate: "2026-12-21", endDate: "2026-12-21" });
  });

  it("uses equal-length adjacent windows for completed-period and custom presets", () => {
    expect(
      getSalesReportComparisonDateRange(
        { startDate: "2026-11-01", endDate: "2026-11-30" },
        "previous_period",
        "last_month",
      ),
    ).toEqual({ startDate: "2026-10-02", endDate: "2026-10-31" });
    expect(
      getSalesReportComparisonDateRange(
        { startDate: "2026-12-01", endDate: "2026-12-22" },
        "previous_period",
      ),
    ).toEqual({ startDate: "2026-11-09", endDate: "2026-11-30" });
    expect(
      getSalesReportComparisonDateRange(
        { startDate: "2026-12-14", endDate: "2026-12-20" },
        "previous_period",
        "last_week",
      ),
    ).toEqual({ startDate: "2026-12-07", endDate: "2026-12-13" });
    expect(
      getSalesReportComparisonDateRange(
        { startDate: "2026-10-01", endDate: "2026-12-31" },
        "previous_period",
        "last_quarter",
      ),
    ).toEqual({ startDate: "2026-07-01", endDate: "2026-09-30" });
    expect(
      getSalesReportComparisonDateRange(
        { startDate: "2025-01-01", endDate: "2025-12-31" },
        "previous_period",
        "last_year",
      ),
    ).toEqual({ startDate: "2024-01-01", endDate: "2024-12-31" });
  });

  it("uses the prior calendar-year window for previous-year comparisons", () => {
    expect(
      getSalesReportComparisonDateRange(
        { startDate: "2026-12-01", endDate: "2026-12-22" },
        "previous_year",
        "month_to_date",
      ),
    ).toEqual({ startDate: "2025-12-01", endDate: "2025-12-22" });
  });

  it("keeps date-only leap-year boundaries stable west of UTC", () => {
    expect(
      getSalesReportComparisonDateRange(
        { startDate: "2024-01-01", endDate: "2024-01-01" },
        "previous_year",
      ),
    ).toEqual({ startDate: "2023-01-01", endDate: "2023-01-01" });
    expect(
      getSalesReportComparisonDateRange(
        { startDate: "2025-01-01", endDate: "2025-01-01" },
        "previous_year",
      ),
    ).toEqual({ startDate: "2024-01-01", endDate: "2024-01-01" });
  });
});
