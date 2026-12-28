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

it("does not download a partial matching export after access is denied", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ result: { items: [{ orderId: "a" }], nextCursor: "next" } }),
    )
    .mockResolvedValueOnce(Response.json({ result: { csv: "Order number\r\nA\r\n", count: 1 } }))
    .mockResolvedValueOnce(new Response(null, { status: 403 }));
  vi.stubGlobal("fetch", fetch);
  const createUrl = vi.fn();
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = createUrl;
    },
  );
  render(<AdminOrderSummaryExport orderIds={["a"]} filters={{ status: "paid" }} />);
  fireEvent.click(screen.getByRole("button", { name: "Export matching orders" }));
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toContain("No file was downloaded"),
  );
  expect(createUrl).not.toHaveBeenCalled();
});

it("requests line-level exports for the current page", async () => {
  const fetcher = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ result: { csv: "Order number,Variant ID\r\nA,sand\r\n", count: 1 } }),
  });
  vi.stubGlobal("fetch", fetcher);
  const createUrl = vi.fn().mockReturnValue("blob:lines");
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = createUrl;
      static revokeObjectURL = vi.fn();
    },
  );
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  render(<AdminOrderSummaryExport orderIds={["a"]} />);
  fireEvent.click(screen.getByRole("button", { name: "Export current page lines" }));
  await waitFor(() => expect(screen.getByRole("status").textContent).toContain("lines for 1"));
  expect(fetcher).toHaveBeenCalledWith(
    "/api/cms/v1/ops/tancommerceExportAdminOrderLines",
    expect.objectContaining({ body: JSON.stringify({ orderIds: ["a"] }) }),
  );
  expect(createUrl).toHaveBeenCalled();
});

it("queues a filtered order export and shows its status", async () => {
  const jobId = "aa701dce-6ad0-43df-a2e4-cd8750700911";
  const fetcher = vi.fn(async (url: string) =>
    url.includes("RequestOrderCsvExport")
      ? Response.json({ result: { status: "queued", jobId } })
      : Response.json({ result: { status: "ready" } }),
  );
  vi.stubGlobal("fetch", fetcher);
  render(<AdminOrderSummaryExport orderIds={["a"]} filters={{ status: "paid" }} />);
  fireEvent.click(screen.getByRole("button", { name: "Email matching order lines" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Download queued CSV" })).toBeDefined(),
  );
  const request = fetcher.mock.calls[0];
  expect(request?.[0]).toContain("tancommerceRequestOrderCsvExport");
  expect(fetcher).toHaveBeenCalledWith(
    "/api/cms/v1/ops/tancommerceRequestOrderCsvExport",
    expect.objectContaining({ method: "POST", body: expect.stringContaining('"kind":"lines"') }),
  );
  expect(new URL(window.location.href).searchParams.get("exportJob")).toBe(jobId);
  window.history.replaceState(null, "", "/");
});
