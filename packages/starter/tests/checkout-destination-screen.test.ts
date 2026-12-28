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
import type { OrderQuantityGuidance } from "../src/quantity-guidance.ts";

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

function emptyOrderQuantityGuidance(): OrderQuantityGuidance | null {
  return null;
}

function checkoutReview(checkoutDestinationInputEnabled: boolean) {
  return {
    version: "f".repeat(64),
    currency: "USD",
    subtotal: 2300,
    payableAmount: 2300,
    shippingRequired: true,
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
    quantityGuidance: {},
    orderQuantityGuidance: emptyOrderQuantityGuidance(),
    checkoutDestinationInputEnabled,
    billingDestinationInputEnabled: false,
    shippingMethodSelectionEnabled: false,
    shippingMethods: [] as Array<{
      id: string;
      name: string;
      amount: number;
      currency: string;
      pickup?: { location?: string; hours?: string; instructions?: string };
    }>,
    unsupportedShippingMethodCount: 0,
    shippingMethodRequired: false,
    checkoutDestination: { country: "US", region: "CA", postcode: "94103", city: "San Francisco" },
  };
}

type CheckoutReview =
  | ReturnType<typeof checkoutReview>
  | { shippingMethodUnavailable: true }
  | {
      billingDestinationRequired: true;
      billingDestinationInputEnabled: boolean;
      checkoutDestinationInputEnabled?: boolean;
      checkoutDestination?: { country: string; region?: string; postcode?: string; city?: string };
      billingDestination?: { country: string; region?: string; postcode?: string; city?: string };
    };

async function renderCheckout(enabled: boolean, data: CheckoutReview = checkoutReview(enabled)) {
  const { Route } = await import("../src/routes/checkout.tsx");
  vi.spyOn(Route, "useLoaderData").mockReturnValue(data);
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

it("suggests local areas for the entered geography and preserves manual city entry", async () => {
  saveDestination.mockResolvedValue(["San Francisco", "Daly City"]);
  await renderCheckout(true);
  const city = screen.getByLabelText("City or town");
  fireEvent.focus(city);
  await waitFor(() => expect(city.getAttribute("list")).toBe("checkout-delivery-areas"));
  expect(document.querySelector('option[value="Daly City"]')).not.toBeNull();
  expect(saveDestination).toHaveBeenCalledWith({
    data: { country: "US", region: "CA", postcode: "94103" },
  });
  fireEvent.change(screen.getByLabelText("Country code"), { target: { value: "ES" } });
  expect(city.hasAttribute("list")).toBe(false);
  fireEvent.change(city, { target: { value: "Málaga" } });
  expect(city).toHaveProperty("value", "Málaga");
}, 30_000);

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
    expect(screen.getByText(/Checkout destination saved/).textContent).toContain(
      "totals have been refreshed",
    ),
  );
  expect(saveDestination).toHaveBeenCalledWith({
    data: { destination: { country: "GB", region: "ON", postcode: "M5V 2T6", city: "Toronto" } },
  });

  fireEvent.click(screen.getByRole("button", { name: "Clear destination" }));
  await waitFor(() =>
    expect(screen.getByText(/Checkout destination cleared/).textContent).toContain(
      "totals have been refreshed",
    ),
  );
  expect(saveDestination).toHaveBeenLastCalledWith({ data: { destination: null } });
});

it("omits the destination fields unless the host enables them", async () => {
  await renderCheckout(false);
  expect(screen.queryByRole("heading", { name: "Checkout destination" })).toBeNull();
  expect(screen.queryByLabelText("Country code")).toBeNull();
});

it("omits the shipping summary for a virtual-only checkout", async () => {
  await renderCheckout(true, { ...checkoutReview(true), shippingRequired: false });

  expect(screen.getByText("Subtotal")).toBeTruthy();
  expect(screen.queryByText("Shipping")).toBeNull();
});

it("hides unverified converted prices and blocks payment when the breakdown is unavailable", async () => {
  const base = checkoutReview(true);
  const unavailableReview = {
    ...base,
    taxDisplayUnavailable: true,
    taxDisplayMessage: "Tax-adjusted checkout prices are unavailable.",
    displaySubtotal: 0,
    items: [
      {
        ...base.items[0],
        displayAmount: null,
        afterCouponDisplayAmount: null,
      },
    ],
  };
  await renderCheckout(true, unavailableReview);

  expect(screen.getByText("Tax-adjusted checkout prices are unavailable.")).toBeTruthy();
  expect(screen.getByText("Price unavailable")).toBeTruthy();
  expect(screen.getAllByText("Unavailable").length).toBeGreaterThan(0);
  expect(screen.getByRole("button", { name: "Continue to secure payment" })).toHaveProperty(
    "disabled",
    true,
  );
});

it("renders an enabled billing location form and saves its distinct cart value", async () => {
  saveDestination.mockResolvedValue({ updated: true });
  await renderCheckout(true, {
    ...checkoutReview(true),
    billingDestinationInputEnabled: true,
    billingDestination: { country: "CA", region: "ON" },
  });

  expect(screen.getByLabelText("Billing country code")).toHaveProperty("value", "CA");
  fireEvent.change(screen.getByLabelText("Billing country code"), { target: { value: "gb" } });
  fireEvent.change(screen.getByLabelText("Billing region or state"), {
    target: { value: "ON" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save billing location" }));

  await waitFor(() => expect(screen.getByText(/Billing location saved/)).toBeTruthy());
  expect(saveDestination).toHaveBeenCalledWith({
    data: { destination: { country: "GB", region: "ON" } },
  });
});

it("offers billing location entry when billing tax policy blocks checkout", async () => {
  saveDestination.mockResolvedValue({ updated: true });
  await renderCheckout(true, {
    billingDestinationRequired: true,
    billingDestinationInputEnabled: true,
  });

  expect(
    screen.getByRole("heading", { name: "Billing location required for checkout" }),
  ).toBeTruthy();
  expect(screen.getByLabelText("Billing country code")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Save billing location" })).toBeTruthy();
});

it("keeps shipping destination entry available when billing tax also requires a billing location", async () => {
  saveDestination.mockResolvedValue({ updated: true });
  await renderCheckout(true, {
    billingDestinationRequired: true,
    billingDestinationInputEnabled: true,
    checkoutDestinationInputEnabled: true,
    checkoutDestination: { country: "US", region: "CA", postcode: "94103" },
    billingDestination: { country: "CA", region: "ON" },
  });

  expect(screen.getByLabelText("Country code")).toHaveProperty("value", "US");
  expect(screen.getByLabelText("Billing country code")).toHaveProperty("value", "CA");
  fireEvent.change(screen.getByLabelText("Country code"), { target: { value: "GB" } });
  fireEvent.click(screen.getByRole("button", { name: "Update destination" }));

  await waitFor(() => expect(screen.getByText(/Checkout destination saved/)).toBeTruthy());
  expect(saveDestination).toHaveBeenCalledWith({
    data: { destination: { country: "GB", region: "CA", postcode: "94103" } },
  });
});

it("saves a shopper-selected configured flat rate and keeps payment blocked until repricing", async () => {
  saveDestination.mockResolvedValue({ updated: true });
  await renderCheckout(true, {
    ...checkoutReview(true),
    shippingMethodSelectionEnabled: true,
    shippingMethods: [{ id: "standard", name: "Standard delivery", amount: 850, currency: "USD" }],
    shippingMethodRequired: true,
  });

  const payment = screen.getByRole("button", { name: "Continue to secure payment" });
  expect(payment).toHaveProperty("disabled", true);
  expect(screen.getByText("$8.50")).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: /Standard delivery/ }));
  await waitFor(() =>
    expect(
      screen.getByText("Shipping method saved. Your totals have been refreshed."),
    ).toBeTruthy(),
  );
  expect(saveDestination).toHaveBeenCalledWith({ data: { shippingMethodId: "standard" } });
  expect(payment).toHaveProperty("disabled", true);
});

it("renders an eligible free-shipping choice from checkout quote data", async () => {
  await renderCheckout(true, {
    ...checkoutReview(true),
    shippingMethodSelectionEnabled: true,
    shippingMethods: [{ id: "free", name: "Free delivery", amount: 0, currency: "USD" }],
    shippingMethodRequired: true,
  });

  const freeShippingOption = screen.getByRole("radio", { name: /Free delivery/ });
  expect(freeShippingOption.closest("label")?.textContent).toContain("$0.00");
});

it("renders and saves a local-pickup choice with its configured cart-wide price", async () => {
  saveDestination.mockResolvedValue({ updated: true });
  await renderCheckout(true, {
    ...checkoutReview(true),
    shippingMethodSelectionEnabled: true,
    shippingMethods: [
      {
        id: "pickup",
        name: "Collect from store",
        amount: 425,
        currency: "USD",
        pickup: { location: "Collection desk", hours: "Mon to Fri" },
      },
    ],
    shippingMethodRequired: true,
  });

  const pickupOption = screen.getByRole("radio", { name: /Collect from store/ });
  expect(pickupOption.closest("label")?.textContent).toContain("$4.25");
  expect(pickupOption.closest("label")?.textContent).toContain("Collection desk");
  fireEvent.click(pickupOption);
  await waitFor(() =>
    expect(
      screen.getByText("Shipping method saved. Your totals have been refreshed."),
    ).toBeTruthy(),
  );
  expect(saveDestination).toHaveBeenCalledWith({ data: { shippingMethodId: "pickup" } });
});

it("lets the shopper clear a shipping method that became unavailable", async () => {
  saveDestination.mockResolvedValue({ updated: true });
  await renderCheckout(true, { shippingMethodUnavailable: true });

  fireEvent.click(screen.getByRole("button", { name: "Clear unavailable shipping method" }));
  await waitFor(() =>
    expect(
      screen.getByText("Unavailable shipping method cleared. Review your order again."),
    ).toBeTruthy(),
  );
  expect(saveDestination).toHaveBeenCalledWith({ data: { shippingMethodId: null } });
});

it("blocks confirmation while a destination update is pending and unlocks after failure", async () => {
  const pending: { reject?: (reason: Error) => void } = {};
  saveDestination.mockReturnValue(
    new Promise((_resolve, reject) => {
      pending.reject = reject;
    }),
  );
  await renderCheckout(true);
  const confirm = screen.getByRole("button", { name: "Continue to secure payment" });
  expect(confirm).toHaveProperty("disabled", false);
  fireEvent.click(screen.getByRole("button", { name: "Update destination" }));
  expect(confirm).toHaveProperty("disabled", true);
  pending.reject?.(new Error("Destination unavailable"));
  await waitFor(() => expect(screen.getByText("Destination unavailable")).toBeTruthy());
  expect(confirm).toHaveProperty("disabled", false);
});

it("renders public quantity guidance for the matching checkout item", async () => {
  const review = {
    ...checkoutReview(false),
    quantityGuidance: { sand: { min: 2, max: 5, step: null } },
  };
  await renderCheckout(false, review);
  expect(screen.getByText("Item quantity · minimum 2, maximum 5")).toBeDefined();
});

it("shows eligible order limits in the checkout summary", async () => {
  await renderCheckout(false, {
    ...checkoutReview(false),
    orderQuantityGuidance: { min: 3, max: 10, minValue: 1000, currency: "USD" },
  });
  expect(screen.getByText("Eligible item quantity · minimum 3, maximum 10")).toBeTruthy();
  expect(
    screen.getByText(/Eligible merchandise before coupons, tax, shipping and fees · minimum/),
  ).toBeTruthy();
});
