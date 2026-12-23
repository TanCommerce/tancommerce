import type { CategorySalesReport } from "./category-sales-report-loader.ts";
import { SalesReportChart } from "./sales-report-chart-view.tsx";

export { SalesReportChart } from "./sales-report-chart-view.tsx";

export function CategorySalesReportChart({
  current,
  comparison,
}: {
  current: CategorySalesReport;
  comparison?: CategorySalesReport;
}) {
  return (
    <SalesReportChart
      current={current}
      comparison={comparison}
      description="Whole-store totals."
      headingId="category-sales-chart-heading"
    />
  );
}
