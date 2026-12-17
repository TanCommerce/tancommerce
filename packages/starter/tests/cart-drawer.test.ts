// @vitest-environment jsdom
import { createElement } from "react";
import { createAgent } from "@ui-sdk/react/agent";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { CartDrawer } from "../src/cart-drawer.tsx";
import { loadCartProducts } from "../src/cart-products.functions.ts";

vi.mock("../src/cart-products.functions.ts", () => ({ loadCartProducts: vi.fn(async () => []) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.mocked(loadCartProducts).mockReset().mockResolvedValue([]);
  Reflect.deleteProperty(Element.prototype, "getAnimations");
});

it("loads details for cart items absent from the displayed catalog page", async () => {
  Object.defineProperty(Element.prototype, "getAnimations", {
    configurable: true,
    value: () => [],
  });
  vi.mocked(loadCartProducts).mockResolvedValue([
    { id: "other", title: "Other product", image: null, variants: [] },
  ]);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        result: {
          items: [
            {
              variantId: "other-variant",
              productId: "other",
              quantity: 1,
              unitAmount: 500,
              currency: "USD",
            },
          ],
          currency: "USD",
        },
      }),
    ),
  );
  render(createElement(CartDrawer, { products: [] }));
  await waitFor(() => expect(loadCartProducts).toHaveBeenCalledWith({ data: { ids: ["other"] } }));
  fireEvent.click(screen.getByRole("button", { name: "Cart, 1 item" }));
  expect(await screen.findByText("Other product")).toBeTruthy();
});

it("shows the private cart count and opens the shopper's item in a drawer", async () => {
  Object.defineProperty(Element.prototype, "getAnimations", {
    configurable: true,
    value: () => [],
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        result: {
          items: [
            { variantId: "sand", productId: "mug", quantity: 2, unitAmount: 2400, currency: "USD" },
          ],
          currency: "USD",
        },
      }),
    ),
  );
  render(
    createElement(CartDrawer, {
      products: [
        {
          id: "mug",
          title: "Mug",
          image: null,
          variants: [
            {
              id: "sand",
              price: { amount: 2400, currency: "USD" },
              regularPrice: { amount: 5000, currency: "USD" },
            },
          ],
        },
      ],
    }),
  );
  await waitFor(() => expect(screen.getByRole("button", { name: "Cart, 2 items" })).toBeTruthy());
  expect(
    createAgent()
      .snapshot()
      .map((item) => item.label),
  ).toContain("Cart, 2 items");
  fireEvent.click(screen.getByRole("button", { name: "Cart, 2 items" }));
  expect((await screen.findByRole("dialog", { hidden: true })).hasAttribute("data-open")).toBe(
    true,
  );
  expect(screen.getByText("Mug")).toBeTruthy();
  expect(screen.getByText("$100.00").tagName).toBe("DEL");
  expect(screen.getAllByText("$48.00")).toHaveLength(2);
  expect(screen.getAllByText("$48.00")[0]?.tagName).toBe("INS");
});
