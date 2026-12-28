// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { VariationSelection } from "../src/variation-selection.tsx";

const { resolvePreview } = vi.hoisted(() => ({ resolvePreview: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => ({ validator: () => ({ handler: () => resolvePreview }) }),
}));

afterEach(() => {
  cleanup();
  resolvePreview.mockReset();
});

it("preselects only supplied values and lets the shopper change them", async () => {
  resolvePreview.mockResolvedValueOnce("blue-shirt");
  const onResolved = vi.fn();
  render(
    <VariationSelection
      productId="shirt"
      defaultTerms={["red"]}
      attributes={[
        {
          id: "color",
          name: "Color",
          terms: [
            { id: "red", name: "Red" },
            { id: "blue", name: "Blue" },
          ],
        },
        { id: "size", name: "Size", terms: [{ id: "large", name: "Large" }] },
      ]}
      onResolved={onResolved}
    />,
  );
  expect(screen.getByLabelText("Color")).toHaveProperty("value", "red");
  expect(screen.getByLabelText("Size")).toHaveProperty("value", "");
  fireEvent.change(screen.getByLabelText("Color"), { target: { value: "blue" } });
  expect(resolvePreview).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Size"), { target: { value: "large" } });
  await waitFor(() => expect(onResolved).toHaveBeenCalledWith("blue-shirt"));
  expect(resolvePreview).toHaveBeenLastCalledWith({
    data: { productId: "shirt", terms: ["blue", "large"] },
  });
});

it("resolves complete selections and ignores stale preview responses", async () => {
  const first: { resolve?: (id: string) => void } = {};
  const pending = new Promise<string>((resolve) => {
    first.resolve = resolve;
  });
  resolvePreview.mockImplementationOnce(() => pending).mockResolvedValueOnce("red-variant");
  const onResolved = vi.fn();
  render(
    <VariationSelection
      productId="shirt"
      attributes={[
        {
          id: "color",
          name: "Color",
          terms: [
            { id: "blue", name: "Blue" },
            { id: "red", name: "Red" },
          ],
        },
      ]}
      onResolved={onResolved}
    />,
  );
  const select = screen.getByLabelText("Color");
  fireEvent.change(select, { target: { value: "blue" } });
  fireEvent.change(select, { target: { value: "red" } });
  await waitFor(() => expect(onResolved).toHaveBeenCalledWith("red-variant"));
  first.resolve?.("blue-variant");
  await Promise.resolve();
  expect(onResolved).not.toHaveBeenCalledWith("blue-variant");
  expect(resolvePreview).toHaveBeenLastCalledWith({
    data: { productId: "shirt", terms: ["red"] },
  });
  fireEvent.change(select, { target: { value: "" } });
  expect(onResolved).toHaveBeenLastCalledWith(null);
});
