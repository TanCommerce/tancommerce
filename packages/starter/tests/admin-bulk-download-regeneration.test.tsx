// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { AdminBulkDownloadRegeneration } from "../src/admin-bulk-download-regeneration.tsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("requires confirmation and reports each selected order's result", async () => {
  const first = "checkout-" + "a".repeat(64);
  const second = "checkout-" + "b".repeat(64);
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(
      JSON.stringify({
        result: {
          results: [
            { orderId: first, status: "regenerated" },
            { orderId: second, status: "ineligible" },
          ],
        },
      }),
    ),
  );
  render(
    <AdminBulkDownloadRegeneration
      orders={[
        { orderId: first, orderNumber: "1001" },
        { orderId: second, orderNumber: "1002" },
      ]}
    />,
  );
  const submit = screen.getByRole("button", { name: "Regenerate selected permissions" });
  const confirm = screen.getByRole("checkbox", { name: /Confirm replacement/ });
  fireEvent.click(screen.getByRole("checkbox", { name: "1001" }));
  fireEvent.click(confirm);
  fireEvent.click(screen.getByRole("checkbox", { name: "1002" }));
  expect(submit).toHaveProperty("disabled", true);
  fireEvent.click(confirm);
  fireEvent.click(submit);
  await waitFor(() => expect(screen.getByText(first + " · regenerated")).toBeTruthy());
  expect(screen.getByText(second + " · ineligible")).toBeTruthy();
  expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)) as unknown).toEqual({
    orderIds: [first, second],
    confirmReplace: true,
  });
});

it("requires a refresh after an unconfirmed response", async () => {
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
  render(<AdminBulkDownloadRegeneration orders={[{ orderId: "first", orderNumber: "1001" }]} />);
  fireEvent.click(screen.getByRole("checkbox", { name: "1001" }));
  fireEvent.click(screen.getByRole("checkbox", { name: /Confirm replacement/ }));
  fireEvent.click(screen.getByRole("button", { name: "Regenerate selected permissions" }));
  await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Refresh"));
});
