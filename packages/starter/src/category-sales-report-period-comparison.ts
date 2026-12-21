export type CategorySalesPeriodItem = {
  categoryId: string;
  categoryName: string;
  currency: string;
  products: number;
  itemsSold: number;
  netSales: number;
  orders: number;
};

export type CategorySalesPeriodRow = {
  categoryId: string;
  categoryName: string;
  currency: string;
  currentProducts: number;
  previousProducts: number;
  currentItemsSold: number;
  previousItemsSold: number;
  currentNetSales: number;
  previousNetSales: number;
  currentOrders: number;
  previousOrders: number;
};

export function getCategorySalesPeriodComparisonIds(
  currentRows: ReadonlyArray<CategorySalesPeriodItem>,
  selectedCategoryIds: ReadonlyArray<string>,
) {
  return selectedCategoryIds.length > 0
    ? [...new Set(selectedCategoryIds)]
    : [...new Set(currentRows.map((row) => row.categoryId))];
}

export function buildCategorySalesPeriodRows(
  currentRows: ReadonlyArray<CategorySalesPeriodItem>,
  previousRows: ReadonlyArray<CategorySalesPeriodItem>,
): Array<CategorySalesPeriodRow> {
  const currentByKey = new Map(
    currentRows.map((row) => [`${row.categoryId}\u0000${row.currency}`, row]),
  );
  const previousByKey = new Map(
    previousRows.map((row) => [`${row.categoryId}\u0000${row.currency}`, row]),
  );
  const keys = [...new Set([...currentByKey.keys(), ...previousByKey.keys()])];

  return keys.map((key) => {
    const current = currentByKey.get(key);
    const previous = previousByKey.get(key);
    const item = current ?? previous;
    if (!item) {
      throw new Error("A category comparison key has no corresponding row.");
    }
    return {
      categoryId: item.categoryId,
      categoryName: current?.categoryName ?? previous?.categoryName ?? item.categoryName,
      currency: item.currency,
      currentProducts: current?.products ?? 0,
      previousProducts: previous?.products ?? 0,
      currentItemsSold: current?.itemsSold ?? 0,
      previousItemsSold: previous?.itemsSold ?? 0,
      currentNetSales: current?.netSales ?? 0,
      previousNetSales: previous?.netSales ?? 0,
      currentOrders: current?.orders ?? 0,
      previousOrders: previous?.orders ?? 0,
    };
  });
}
