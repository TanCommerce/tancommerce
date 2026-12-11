// @vitest-environment jsdom
import { createElement } from "react";
import { createAgent } from "@ui-sdk/react/agent";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { CartDrawer } from "../src/cart-drawer.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Element.prototype, "getAnimations");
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
          variants: [{ id: "sand" }],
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
  expect(screen.getAllByText("$48.00")).toHaveLength(2);
});
