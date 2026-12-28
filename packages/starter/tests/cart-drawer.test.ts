// @vitest-environment jsdom
import { createElement } from "react";
import { createAgent } from "@ui-sdk/react/agent";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { CartDrawer } from "../src/cart-drawer.tsx";
import { loadCartOrderQuantityGuidance } from "../src/quantity-guidance.functions.ts";
import { loadCartProducts } from "../src/cart-products.functions.ts";

type CartTaxPresentation =
  | { available: false; message: string }
  | {
      available: true;
      currency: string;
      subtotal: number;
      priceDisplaySuffix: string;
      taxDisplayCart: "inclusive" | "exclusive";
      taxPriceBasis: "inclusive" | "exclusive";
      lines: Array<{
        variantId: string;
        unitAmount: number;
        quantity: number;
        amount: number;
        originalAmount: number;
      }>;
    };

const { getCartTaxPresentation } = vi.hoisted(() => ({
  getCartTaxPresentation: vi.fn(async (): Promise<CartTaxPresentation> => ({
    available: false,
    message: "Tax-adjusted cart prices are unavailable.",
  })),
}));

vi.mock("../src/quantity-guidance.functions.ts", () => ({
  loadCartQuantityGuidance: vi.fn(async () => ({})),
  loadCartOrderQuantityGuidance: vi.fn(async () => null),
}));
vi.mock("../src/cart-products.functions.ts", () => ({ loadCartProducts: vi.fn(async () => []) }));
vi.mock("../src/cart-tax-presentation.functions.ts", () => ({
  loadCartTaxPresentation: vi.fn(),
}));
vi.mock("@tanstack/react-start", async (importOriginal) => {
  // oxlint-disable-next-line typescript/consistent-type-imports
  const original = await importOriginal<typeof import("@tanstack/react-start")>();
  return { ...original, useServerFn: () => getCartTaxPresentation };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.mocked(loadCartProducts).mockReset().mockResolvedValue([]);
  vi.mocked(loadCartOrderQuantityGuidance).mockReset().mockResolvedValue(null);
  getCartTaxPresentation
    .mockReset()
    .mockResolvedValue({ available: false, message: "Tax-adjusted cart prices are unavailable." });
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
  vi.mocked(loadCartOrderQuantityGuidance).mockResolvedValue({ min: 3, max: null });
  getCartTaxPresentation.mockResolvedValue({
    available: true,
    currency: "USD",
    subtotal: 4800,
    priceDisplaySuffix: "",
    taxDisplayCart: "exclusive",
    taxPriceBasis: "exclusive",
    lines: [
      {
        variantId: "sand",
        unitAmount: 2400,
        quantity: 2,
        amount: 4800,
        originalAmount: 4800,
      },
    ],
  });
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
  expect(await screen.findByText("Eligible item quantity · minimum 3")).toBeTruthy();
  expect((await screen.findByText("$100.00")).tagName).toBe("DEL");
  expect(await screen.findAllByText("$48.00")).toHaveLength(2);
  expect((await screen.findAllByText("$48.00"))[0]?.tagName).toBe("INS");
});

it("shows the shopper notice without revealing inventory or backorder policy", async () => {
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
            {
              variantId: "sand",
              productId: "mug",
              quantity: 2,
              unitAmount: 2400,
              currency: "USD",
              backorderNotice: true,
            },
          ],
          currency: "USD",
        },
      }),
    ),
  );
  render(
    createElement(CartDrawer, {
      products: [{ id: "mug", title: "Mug", image: null, variants: [{ id: "sand" }] }],
    }),
  );

  fireEvent.click(await screen.findByRole("button", { name: "Cart, 2 items" }));
  expect(
    await screen.findByText(
      "Some or all of this quantity may be backordered. Final stock allocation is checked at checkout.",
    ),
  ).toBeTruthy();
});

it("does not show stale local prices when the server quote is unavailable", async () => {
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
          variants: [{ id: "sand", price: { amount: 2400, currency: "USD" } }],
        },
      ],
    }),
  );

  fireEvent.click(await screen.findByRole("button", { name: "Cart, 2 items" }));
  expect(await screen.findByText("Tax-adjusted cart prices are unavailable.")).toBeTruthy();
  expect(screen.queryByText("$48.00")).toBeNull();
});
