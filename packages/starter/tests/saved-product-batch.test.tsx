// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { SavedProductBatch } from "../src/saved-product-batch.tsx";

const { loadOptions } = vi.hoisted(() => ({ loadOptions: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => ({ validator: () => ({ handler: () => loadOptions }) }),
}));

afterEach(() => {
  cleanup();
  loadOptions.mockReset();
});

it("submits only selected products with their chosen variation terms", async () => {
  loadOptions.mockResolvedValue([
    { productId: "cup", options: null, available: true },
    {
      productId: "shirt",
      options: [{ id: "color", name: "Color", terms: [{ id: "blue", name: "Blue" }] }],
      available: true,
    },
    { productId: "hidden", options: null, available: false },
  ]);
  const onAdd = vi.fn(async () => {});
  render(
    <SavedProductBatch productIds={["cup", "shirt", "hidden"]} disabled={false} onAdd={onAdd} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Choose products for cart" }));
  const cup = await screen.findByLabelText("cup");
  expect(loadOptions).toHaveBeenCalledWith({ data: { productIds: ["cup", "shirt", "hidden"] } });
  expect(screen.getByLabelText(/hidden/)).toHaveProperty("disabled", true);
  fireEvent.click(cup);
  fireEvent.click(screen.getByLabelText("shirt"));
  fireEvent.change(screen.getByLabelText("Color"), { target: { value: "blue" } });
  const form = screen
    .getByRole("button", { name: "Move selected products to cart" })
    .closest("form");
  if (!form) {
    throw new Error("Missing batch form");
  }
  fireEvent.submit(form);
  await waitFor(() =>
    expect(onAdd).toHaveBeenCalledWith([
      { productId: "cup" },
      { productId: "shirt", attributeTermIds: ["blue"] },
    ]),
  );
});

it("allows retry after options cannot be loaded", async () => {
  loadOptions.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce([]);
  render(<SavedProductBatch productIds={["cup"]} disabled={false} onAdd={vi.fn()} />);
  const button = screen.getByRole("button", { name: "Choose products for cart" });
  fireEvent.click(button);
  expect(await screen.findByRole("status")).toHaveProperty(
    "textContent",
    "Product options could not be loaded. Try again.",
  );
  fireEvent.click(button);
  expect(
    await screen.findByRole("button", { name: "Move selected products to cart" }),
  ).toHaveProperty("disabled", true);
});

it("restores a single saved variation in the batch form", async () => {
  loadOptions.mockResolvedValue([
    {
      productId: "shirt",
      options: [
        {
          id: "color",
          name: "Color",
          terms: [
            { id: "blue", name: "Blue" },
            { id: "red", name: "Red" },
          ],
        },
      ],
      available: true,
    },
  ]);
  const onAdd = vi.fn(async () => {});
  render(
    <SavedProductBatch
      productIds={["shirt"]}
      disabled={false}
      onAdd={onAdd}
      savedSelections={[{ productId: "shirt", attributeTermIds: ["blue"] }]}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Choose products for cart" }));
  fireEvent.click(await screen.findByLabelText("shirt"));
  expect(screen.getByLabelText("Color")).toHaveProperty("value", "blue");
  const form = screen
    .getByRole("button", { name: "Move selected products to cart" })
    .closest("form");
  if (!form) {
    throw new Error("Missing batch form");
  }
  fireEvent.submit(form);
  await waitFor(() =>
    expect(onAdd).toHaveBeenCalledWith([{ productId: "shirt", attributeTermIds: ["blue"] }]),
  );
});

it("keeps unsaved choices out of a wishlist move", async () => {
  loadOptions.mockResolvedValue([
    {
      productId: "shirt",
      options: [
        {
          id: "color",
          name: "Color",
          terms: [
            { id: "blue", name: "Blue" },
            { id: "red", name: "Red" },
          ],
        },
      ],
      available: true,
    },
  ]);
  const onAdd = vi.fn(async () => {});
  render(
    <SavedProductBatch
      productIds={["shirt"]}
      disabled={false}
      onAdd={onAdd}
      savedSelections={[{ productId: "shirt", attributeTermIds: ["blue"] }]}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Choose products for cart" }));
  fireEvent.click(await screen.findByLabelText("shirt"));
  fireEvent.change(screen.getByLabelText("Color"), { target: { value: "red" } });
  const form = screen
    .getByRole("button", { name: "Move selected products to cart" })
    .closest("form");
  if (!form) {
    throw new Error("Missing batch form");
  }
  fireEvent.submit(form);
  expect(await screen.findByRole("status")).toHaveProperty(
    "textContent",
    "Choose a saved variation before moving it to the cart.",
  );
  expect(onAdd).not.toHaveBeenCalled();
});
