// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { AdminProductMpnCsv } from "../src/admin-product-mpn-csv.tsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("shows proposed MPN changes and applies only after confirmation", async () => {
  const csv = "SKU,MPN\nRED,000123\n";
  const token = "a".repeat(64);
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    const input = z
      .object({ applyToken: z.string().optional() })
      .parse(JSON.parse(String(init?.body)));
    return new Response(
      JSON.stringify({
        result: {
          status: input.applyToken ? "updated" : "ready",
          token,
          changed: 1,
          unchanged: 0,
          ignoredColumns: [],
          changes: [{ sku: "RED", previous: "", mpn: "000123" }],
        },
      }),
    );
  });
  render(<AdminProductMpnCsv />);
  const file = { size: csv.length, text: async () => csv };
  fireEvent.change(screen.getByLabelText("MPN update CSV"), { target: { files: [file] } });
  const preview = screen.getByRole("button", { name: "Preview MPN updates" });
  await waitFor(() => expect(preview).toHaveProperty("disabled", false));
  fireEvent.click(preview);
  await waitFor(() => expect(screen.getByText("RED · (empty) → 000123")).toBeTruthy());
  const apply = screen.getByRole("button", { name: "Apply MPN updates" });
  expect(apply).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("checkbox", { name: "Confirm these MPN updates" }));
  fireEvent.click(apply);
  await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Updated 1"));
  expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body)) as unknown).toEqual({
    csv,
    applyToken: token,
  });
});
