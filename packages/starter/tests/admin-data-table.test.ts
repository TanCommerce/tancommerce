// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { AdminDataTable } from "../src/admin-data-table.tsx";

afterEach(cleanup);

it("renders named columns and delegates a row action for the current server page", () => {
  const retry = vi.fn();
  const view = render(
    createElement(AdminDataTable<{ id: string; status: string }>, {
      caption: "Recovery targets",
      rows: [{ id: "checkout-1", status: "pending" }],
      getRowId: (row) => row.id,
      columns: [
        { id: "checkout", label: "Checkout", render: (row) => row.id },
        { id: "status", label: "Status", render: (row) => row.status },
        {
          id: "action",
          label: "Action",
          render: (row) =>
            createElement(
              "button",
              {
                onClick: () => {
                  retry(row.id);
                },
              },
              "Retry",
            ),
        },
      ],
    }),
  );
  const table = screen.getByRole("table", { name: "Recovery targets" });
  expect(within(table).getByRole("columnheader", { name: "Status" })).toBeTruthy();
  expect(within(table).getByText("pending")).toBeTruthy();
  fireEvent.click(within(table).getByRole("button", { name: "Retry" }));
  expect(retry).toHaveBeenCalledWith("checkout-1");
  view.unmount();
});
