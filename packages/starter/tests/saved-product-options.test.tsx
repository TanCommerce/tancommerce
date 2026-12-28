// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { SavedProductOptions } from "../src/saved-product-options.tsx";

const { loadOptions } = vi.hoisted(() => ({ loadOptions: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => ({ validator: () => ({ handler: () => loadOptions }) }),
}));

afterEach(() => {
  cleanup();
  loadOptions.mockReset();
});

it("loads choices on demand and submits the selected terms", async () => {
  loadOptions.mockResolvedValue([
    { id: "color", name: "Color", terms: [{ id: "blue", name: "Blue" }] },
  ]);
  const onAdd = vi.fn(async () => {});
  render(<SavedProductOptions productId="shirt" disabled={false} onAdd={onAdd} />);
  expect(loadOptions).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Choose options" }));
  const select = await screen.findByLabelText("Color");
  expect(loadOptions).toHaveBeenCalledWith({ data: { productId: "shirt" } });
  fireEvent.change(select, { target: { value: "blue" } });
  fireEvent.submit(screen.getByRole("button", { name: "Add selection to cart" }).closest("form")!);
  await waitFor(() => expect(onAdd).toHaveBeenCalledWith(["blue"]));
});

it("reports unavailable choices without submitting", async () => {
  loadOptions.mockResolvedValue([]);
  const onAdd = vi.fn(async () => {});
  render(<SavedProductOptions productId="simple" disabled={false} onAdd={onAdd} />);
  fireEvent.click(screen.getByRole("button", { name: "Choose options" }));
  expect(await screen.findByRole("status")).toBeTruthy();
  expect(onAdd).not.toHaveBeenCalled();
});

it("preselects saved terms and submits changes with the requested action label", async () => {
  loadOptions.mockResolvedValue([
    {
      id: "color",
      name: "Color",
      terms: [
        { id: "blue", name: "Blue" },
        { id: "red", name: "Red" },
      ],
    },
  ]);
  const onAdd = vi.fn(async () => {});
  render(
    <SavedProductOptions
      productId="shirt"
      disabled={false}
      onAdd={onAdd}
      selectedTerms={["blue"]}
      actionLabel="Save variation"
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Choose options" }));
  const select = await screen.findByLabelText("Color");
  expect(select).toHaveProperty("value", "blue");
  fireEvent.change(select, { target: { value: "red" } });
  const form = screen.getByRole("button", { name: "Save variation" }).closest("form");
  if (!form) {
    throw new Error("Missing selection form");
  }
  fireEvent.submit(form);
  await waitFor(() => expect(onAdd).toHaveBeenCalledWith(["red"]));
});
