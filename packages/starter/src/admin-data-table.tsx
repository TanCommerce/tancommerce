import {
  createColumnHelper,
  createSortedRowModel,
  rowSortingFeature,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import { useMemo } from "react";
import type { ReactNode } from "react";

const features = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
});
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

type SortValue = string | number | null | undefined;
type Column<T> = {
  id: string;
  label: string;
  render: (row: T) => ReactNode;
  sortValue?: (row: T) => SortValue;
};

function comparableRowValue<T extends object>(row: T, id: string): SortValue {
  const value: unknown = Object.entries(row).find(([key]) => key === id)?.[1];
  return typeof value === "string" || typeof value === "number" || value === null
    ? value
    : undefined;
}

function compareSortValues(leftValue: SortValue, rightValue: SortValue) {
  if (leftValue === undefined || leftValue === null) {
    return rightValue === undefined || rightValue === null ? 0 : 1;
  }
  if (rightValue === undefined || rightValue === null) {
    return -1;
  }
  if (typeof leftValue === "number" && typeof rightValue === "number") {
    return leftValue - rightValue;
  }
  return collator.compare(String(leftValue), String(rightValue));
}

export function AdminDataTable<T extends object>({
  caption,
  columns,
  rows,
  getRowId,
}: {
  caption: string;
  columns: Array<Column<T>>;
  rows: Array<T>;
  getRowId: (row: T) => string;
}) {
  const definitions = useMemo(() => {
    const helper = createColumnHelper<typeof features, T>();
    return helper.columns(
      columns.map((column) => {
        const readSortValue = column.sortValue ?? ((row: T) => comparableRowValue(row, column.id));
        const getSortValue = (row: T) => readSortValue(row) ?? undefined;
        const enableSorting =
          Boolean(column.sortValue) || rows.some((row) => Object.hasOwn(row, column.id));
        if (enableSorting) {
          return helper.accessor((row) => getSortValue(row), {
            id: column.id,
            header: column.label,
            cell: ({ row }) => column.render(row.original),
            sortUndefined: "last",
            sortFn: (left, right) =>
              compareSortValues(getSortValue(left.original), getSortValue(right.original)),
          });
        }
        return helper.display({
          id: column.id,
          header: column.label,
          cell: ({ row }) => column.render(row.original),
        });
      }),
    );
  }, [columns, rows]);
  const table = useTable({ features, columns: definitions, data: rows, getRowId });
  return (
    <table>
      <caption>{caption}</caption>
      <thead>
        {table.getHeaderGroups().map((group) => (
          <tr key={group.id}>
            {group.headers.map((header) => (
              <th
                key={header.id}
                scope="col"
                aria-sort={
                  header.column.getIsSorted() === "asc"
                    ? "ascending"
                    : header.column.getIsSorted() === "desc"
                      ? "descending"
                      : "none"
                }
              >
                {header.isPlaceholder ? null : header.column.getCanSort() ? (
                  <button
                    type="button"
                    aria-label={`Sort by ${header.column.columnDef.header}`}
                    onClick={header.column.getToggleSortingHandler()}
                  >
                    <table.FlexRender header={header} />
                    {header.column.getIsSorted() === "asc"
                      ? " ↑"
                      : header.column.getIsSorted() === "desc"
                        ? " ↓"
                        : null}
                  </button>
                ) : (
                  <table.FlexRender header={header} />
                )}
              </th>
            ))}
          </tr>
        ))}
      </thead>
      <tbody>
        {table.getRowModel().rows.map((row) => (
          <tr key={row.id}>
            {row.getAllCells().map((cell) => (
              <td key={cell.id}>
                <table.FlexRender cell={cell} />
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
