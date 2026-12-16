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

const { saveDestination } = vi.hoisted(() => ({ saveDestination: vi.fn() }));

vi.mock("@tanstack/react-router", async (importOriginal) => {
  // oxlint-disable-next-line typescript/consistent-type-imports
  const original = await importOriginal<typeof import("@tanstack/react-router")>();
  return { ...original, useRouter: () => ({ invalidate: () => Promise.resolve() }) };
});

vi.mock("@tanstack/react-start", async (importOriginal) => {
  // oxlint-disable-next-line typescript/consistent-type-imports
  const original = await importOriginal<typeof import("@tanstack/react-start")>();
  return { ...original, useServerFn: () => saveDestination };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  saveDestination.mockReset();
});

function checkoutReview(checkoutDestinationInputEnabled: boolean) {
  return {
    version: "f".repeat(64),
    currency: "USD",
    subtotal: 2300,
    payableAmount: 2300,
    items: [
      {
        variantId: "sand",
        quantity: 1,
        unitAmount: 2300,
        lineSubtotal: 2300,
        title: "Stoneware Mug",
        image: null,
      },
    ],
    adjustments: { shipping: 0, discount: 0, tax: 0 },
    priceChanges: [],
    checkoutDestinationInputEnabled,
    checkoutDestination: { country: "US", region: "CA", postcode: "94103", city: "San Francisco" },
  };
}

async function renderCheckout(enabled: boolean) {
  const { Route } = await import("../src/routes/checkout.tsx");
  vi.spyOn(Route, "useLoaderData").mockReturnValue(checkoutReview(enabled));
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
}

it("renders the opt-in destination form and refreshes after save and clear", async () => {
  saveDestination.mockResolvedValue({ updated: true });
  await renderCheckout(true);

  expect(screen.getByLabelText("Country code")).toHaveProperty("value", "US");
  expect(screen.getByLabelText("Region or state")).toHaveProperty("value", "CA");
  expect(screen.getByLabelText("Postal code")).toHaveProperty("value", "94103");
  expect(screen.getByLabelText("City or town")).toHaveProperty("value", "San Francisco");

  fireEvent.change(screen.getByLabelText("Country code"), { target: { value: "gb" } });
  fireEvent.change(screen.getByLabelText("Region or state"), { target: { value: " ON " } });
  fireEvent.change(screen.getByLabelText("Postal code"), { target: { value: "M5V 2T6" } });
  fireEvent.change(screen.getByLabelText("City or town"), { target: { value: "Toronto" } });
  fireEvent.click(screen.getByRole("button", { name: "Update destination" }));

  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toContain("totals have been refreshed"),
  );
  expect(saveDestination).toHaveBeenCalledWith({
    data: { destination: { country: "GB", region: "ON", postcode: "M5V 2T6", city: "Toronto" } },
  });

  fireEvent.click(screen.getByRole("button", { name: "Clear destination" }));
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toContain("Checkout destination cleared"),
  );
  expect(saveDestination).toHaveBeenLastCalledWith({ data: { destination: null } });
});

it("omits the destination fields unless the host enables them", async () => {
  await renderCheckout(false);
  expect(screen.queryByRole("heading", { name: "Checkout destination" })).toBeNull();
  expect(screen.queryByLabelText("Country code")).toBeNull();
});
