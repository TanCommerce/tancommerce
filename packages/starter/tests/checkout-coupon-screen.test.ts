// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { afterEach, expect, it, vi } from "vite-plus/test";
import "./checkout-host-fixture.ts";

vi.mock("@tanstack/react-router", async (importOriginal) => {
  // oxlint-disable-next-line typescript/consistent-type-imports
  const original = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...original,
    useRouter: () => ({ invalidate: () => Promise.resolve() }),
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("applies a coupon through the server operation and announces its result", async () => {
  const { Route } = await import("../src/routes/checkout.tsx");
  const loader = vi.spyOn(Route, "useLoaderData").mockReturnValue({
    version: "f".repeat(64),
    currency: "USD",
    subtotal: 4600,
    payableAmount: 4140,
    items: [
      {
        variantId: "mug-sand",
        quantity: 2,
        unitAmount: 2300,
        lineSubtotal: 4600,
        title: "Stoneware Mug",
        image: null,
      },
    ],
    adjustments: { shipping: 0, discount: 0, tax: 0 },
    priceChanges: [],
  });
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ result: { couponCode: "SAVE10" } }),
  });
  vi.stubGlobal("fetch", fetchMock);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Checkout route has no component");
  }
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });

  const screenView = render(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(Screen),
    }),
  );

  fireEvent.change(screen.getByRole("textbox", { name: "Enter a coupon code" }), {
    target: { value: "save10" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Apply coupon" }));
  await waitFor(() => expect(screen.getByRole("status").textContent).toContain("SAVE10 applied"));
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/cms/v1/ops/tancommerceApplyCoupon",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ code: "save10" }),
    }),
  );
  screenView.unmount();

  loader.mockReturnValue({ couponUnavailable: true });
  fetchMock.mockResolvedValueOnce({
    ok: true,
    json: async () => ({ result: { items: [], currency: null } }),
  });
  render(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(Screen),
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Remove unavailable coupon" }));
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toContain("All coupons removed"),
  );
  expect(fetchMock).toHaveBeenLastCalledWith(
    "/api/cms/v1/ops/tancommerceRemoveCoupon",
    expect.objectContaining({ method: "POST", body: "{}" }),
  );
}, 30_000);

it("lists stacked coupons in order and removes only the selected code", async () => {
  const { Route } = await import("../src/routes/checkout.tsx");
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    version: "f".repeat(64),
    currency: "USD",
    subtotal: 4600,
    payableAmount: 4140,
    items: [
      {
        variantId: "mug-sand",
        quantity: 2,
        unitAmount: 2300,
        lineSubtotal: 4140,
        regularUnitAmount: 2500,
        title: "Stoneware Mug",
        image: null,
      },
    ],
    adjustments: { shipping: 0, discount: 460, tax: 0 },
    coupons: [
      {
        code: "FIRST10",
        discountType: "percent",
        discount: 230,
        lineDiscounts: [{ variantId: "mug-sand", amount: 230 }],
        ruleRevision: 1,
        freeShipping: false,
      },
      {
        code: "SECOND10",
        discountType: "percent",
        discount: 230,
        lineDiscounts: [{ variantId: "mug-sand", amount: 230 }],
        ruleRevision: 1,
        freeShipping: false,
      },
    ],
    priceChanges: [],
  });
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ result: { couponCode: "SECOND10", couponCodes: ["SECOND10"] } }),
  });
  vi.stubGlobal("fetch", fetchMock);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Checkout route has no component");
  }
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
  render(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(Screen),
    }),
  );

  expect(screen.getByText("$50.00").tagName).toBe("DEL");
  expect(screen.getAllByText("$46.00").some((element) => element.tagName === "INS")).toBe(true);
  expect(screen.getByText(/After coupons \$41\.40/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Remove FIRST10" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Remove SECOND10" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Remove FIRST10" }));
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toContain("Coupon FIRST10 removed"),
  );
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/cms/v1/ops/tancommerceRemoveCoupon",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ code: "FIRST10" }),
    }),
  );
}, 30_000);
