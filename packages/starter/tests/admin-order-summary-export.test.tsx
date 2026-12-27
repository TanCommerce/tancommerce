// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { AdminOrderSummaryExport } from "../src/admin-order-summary-export.tsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("requests the current authorized page and downloads the returned CSV", async () => {
  const fetch = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ result: { csv: "Order number\r\nTC-1\r\n", count: 1 } }),
  });
  vi.stubGlobal("fetch", fetch);
  const createObjectURL = vi.fn().mockReturnValue("blob:order-export");
  const revokeObjectURL = vi.fn();
  const originalUrl = URL;
  vi.stubGlobal(
    "URL",
    class extends originalUrl {
      static createObjectURL = createObjectURL;
      static revokeObjectURL = revokeObjectURL;
    },
  );
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  render(<AdminOrderSummaryExport orderIds={["order-1"]} />);
  fireEvent.click(screen.getByRole("button", { name: "Export current page" }));
  await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Exported 1"));
  expect(fetch).toHaveBeenCalledWith(
    "/api/cms/v1/ops/tancommerceExportAdminOrderSummaries",
    expect.objectContaining({ body: JSON.stringify({ orderIds: ["order-1"] }), method: "POST" }),
  );
  expect(createObjectURL).toHaveBeenCalled();
  expect(click).toHaveBeenCalled();
  await waitFor(() => expect(revokeObjectURL).toHaveBeenCalledWith("blob:order-export"));
});

it("shows a denied export without creating a download", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));
  render(<AdminOrderSummaryExport orderIds={["order-1"]} />);
  fireEvent.click(screen.getByRole("button", { name: "Export current page" }));
  await waitFor(() => expect(screen.getByRole("status").textContent).toContain("denied"));
});
