// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { AdminVariationCsv } from "../src/admin-variation-csv.tsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("requires a preview and confirmation before applying variation updates", async () => {
  const csv = "SKU,Parent,Stock\nRED,SHIRT,8\n";
  const token = "a".repeat(64);
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(
    async () =>
      new Response(
        JSON.stringify({
          result: {
            status: "ready",
            token,
            changed: 1,
            unchanged: 0,
            changes: [{ sku: "RED", fields: { inventory: 8 } }],
          },
        }),
      ),
  );
  render(<AdminVariationCsv />);
  fireEvent.change(screen.getByLabelText("Variation update CSV"), {
    target: { files: [{ size: csv.length, text: async () => csv }] },
  });
  const preview = screen.getByRole("button", { name: "Preview variation updates" });
  await waitFor(() => expect(preview).toHaveProperty("disabled", false));
  fireEvent.click(preview);
  await waitFor(() => expect(screen.getByText("RED · inventory: 8")).toBeTruthy());
  const apply = screen.getByRole("button", { name: "Apply variation updates" });
  expect(apply).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("checkbox", { name: "Confirm these variation updates" }));
  fireEvent.click(apply);
  await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Updated 1"));
  expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body)) as unknown).toEqual({
    csv,
    applyToken: token,
  });
});
