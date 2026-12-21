import { describe, expect, it } from "vite-plus/test";
import { getCategorySalesComparisonDateRange } from "../src/category-sales-report-date-comparison.ts";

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
});
