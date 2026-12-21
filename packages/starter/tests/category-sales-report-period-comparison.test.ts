import { describe, expect, it } from "vite-plus/test";
import {
  buildCategorySalesPeriodRows,
  getCategorySalesPeriodComparisonIds,
} from "../src/category-sales-report-period-comparison.ts";

const categorySalesItem = (
  categoryId: string,
  currency: string,
  values: Partial<{
    categoryName: string;
    products: number;
    itemsSold: number;
    netSales: number;
    orders: number;
  }> = {},
) => ({
  categoryId,
  categoryName: values.categoryName ?? categoryId,
  currency,
  products: values.products ?? 1,
  itemsSold: values.itemsSold ?? 1,
  netSales: values.netSales ?? 1000,
  orders: values.orders ?? 1,
});

describe("category sales period comparison", () => {
  it("requests each category visible on the current page only once", () => {
    expect(
      getCategorySalesPeriodComparisonIds(
        [
          categorySalesItem("category-home", "USD"),
          categorySalesItem("category-ceramics", "USD"),
          categorySalesItem("category-home", "EUR"),
        ],
        [],
      ),
    ).toEqual(["category-home", "category-ceramics"]);
  });

  it("uses explicitly selected categories even when they are not on the current page", () => {
    expect(
      getCategorySalesPeriodComparisonIds(
        [categorySalesItem("category-home", "USD")],
        ["category-ceramics", "category-home", "category-ceramics"],
      ),
    ).toEqual(["category-ceramics", "category-home"]);
  });

  it("joins rows by category and currency and shows missing-period values as zero", () => {
    expect(
      buildCategorySalesPeriodRows(
        [categorySalesItem("category-home", "USD", { itemsSold: 3, netSales: 4500 })],
        [
          categorySalesItem("category-home", "USD", { itemsSold: 2, netSales: 3000 }),
          categorySalesItem("category-home", "EUR", { categoryName: "Home" }),
          categorySalesItem("category-ceramics", "USD", { categoryName: "Ceramics" }),
        ],
      ),
    ).toEqual([
      {
        categoryId: "category-home",
        categoryName: "category-home",
        currency: "USD",
        currentProducts: 1,
        previousProducts: 1,
        currentItemsSold: 3,
        previousItemsSold: 2,
        currentNetSales: 4500,
        previousNetSales: 3000,
        currentOrders: 1,
        previousOrders: 1,
      },
      {
        categoryId: "category-home",
        categoryName: "Home",
        currency: "EUR",
        currentProducts: 0,
        previousProducts: 1,
        currentItemsSold: 0,
        previousItemsSold: 1,
        currentNetSales: 0,
        previousNetSales: 1000,
        currentOrders: 0,
        previousOrders: 1,
      },
      {
        categoryId: "category-ceramics",
        categoryName: "Ceramics",
        currency: "USD",
        currentProducts: 0,
        previousProducts: 1,
        currentItemsSold: 0,
        previousItemsSold: 1,
        currentNetSales: 0,
        previousNetSales: 1000,
        currentOrders: 0,
        previousOrders: 1,
      },
    ]);
  });
});
