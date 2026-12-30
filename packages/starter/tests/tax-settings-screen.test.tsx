// @vitest-environment jsdom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CmsAuthProvider } from "@tanstack/cms-ui-react";
import { normalizeSession } from "@tanstack/cms-core";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { afterEach, expect, it, vi } from "vite-plus/test";
import "./checkout-host-fixture.ts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

vi.mock("@tanstack/react-router", async (importOriginal) => {
  // oxlint-disable-next-line typescript/consistent-type-imports
  const original = await importOriginal<typeof import("@tanstack/react-router")>();
  return { ...original, useRouter: () => ({ invalidate: () => Promise.resolve() }) };
});

it("renders the private tax-policy controls and marks incomplete base settings", async () => {
  const { Route } = await import("../src/routes/admin.tax-settings.tsx");
  const session = normalizeSession({
    id: "admin",
    name: "Admin",
    email: "admin@example.test",
    role: "admin",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    enabled: true,
    calculationBasedOn: "base",
    shopTaxAddress: null,
    priceBasis: "exclusive",
    rounding: "line",
    taxDisplayShop: "exclusive",
    taxDisplayCart: "exclusive",
    taxTotalDisplay: "itemized",
    priceDisplaySuffix: "",
    version: "revision-token",
    checkoutReady: false,
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Tax settings route has no component");
  }
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
  const html = renderToStaticMarkup(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(CmsAuthProvider, {
        initialSession: session,
        // oxlint-disable-next-line react/no-children-prop
        children: createElement(Screen),
      }),
    }),
  );

  expect(html).toContain("Tax settings");
  expect(html).toContain("Calculate tax based on");
  expect(html).toContain("Store tax address");
  expect(html).toContain("Catalog prices are entered");
  expect(html).toContain("Cart and checkout price display");
  expect(html).toContain("Tax registrations, legal obligations");
  expect(html).toContain("Checkout tax is not ready");
  expect(html).toContain('for="shop-tax-country"');
  expect(html).toContain('aria-live="polite"');
});

it("submits a revisioned tax settings update through the CMS operation", async () => {
  const { Route } = await import("../src/routes/admin.tax-settings.tsx");
  const session = normalizeSession({
    id: "admin",
    name: "Admin",
    email: "admin@example.test",
    role: "admin",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    enabled: true,
    calculationBasedOn: "shipping",
    shopTaxAddress: null,
    priceBasis: "exclusive",
    rounding: "line",
    taxDisplayShop: "exclusive",
    taxDisplayCart: "exclusive",
    taxTotalDisplay: "itemized",
    priceDisplaySuffix: "",
    version: "revision-token",
    checkoutReady: true,
  });
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      result: {
        enabled: true,
        calculationBasedOn: "base",
        shopTaxAddress: { country: "US", city: "Austin" },
        priceBasis: "inclusive",
        rounding: "subtotal",
        taxDisplayShop: "inclusive",
        taxDisplayCart: "exclusive",
        taxTotalDisplay: "single",
        priceDisplaySuffix: " tax included",
        version: "saved-revision-token",
        checkoutReady: true,
      },
    }),
  });
  vi.stubGlobal("fetch", fetchMock);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Tax settings route has no component");
  }
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });

  render(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(CmsAuthProvider, {
        initialSession: session,
        // oxlint-disable-next-line react/no-children-prop
        children: createElement(Screen),
      }),
    }),
  );
  fireEvent.change(screen.getByLabelText("Calculate tax based on"), {
    target: { value: "base" },
  });
  fireEvent.change(screen.getByLabelText("Country code"), { target: { value: "us" } });
  fireEvent.change(screen.getByLabelText("City"), { target: { value: "Austin" } });
  fireEvent.change(screen.getByLabelText("Catalog prices are entered"), {
    target: { value: "inclusive" },
  });
  fireEvent.change(screen.getByLabelText("Round tax"), { target: { value: "subtotal" } });
  fireEvent.change(screen.getByLabelText("Catalog price display"), {
    target: { value: "inclusive" },
  });
  fireEvent.change(screen.getByLabelText("Tax totals"), { target: { value: "single" } });
  fireEvent.change(screen.getByLabelText("Price suffix"), {
    target: { value: " tax included" },
  });
  fireEvent.click(screen.getByLabelText("Enable tax calculations"));
  fireEvent.click(screen.getByRole("button", { name: "Save tax settings" }));

  await waitFor(() => expect(screen.getByText("Tax settings saved.")).toBeTruthy());
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/cms/v1/ops/tancommerceSaveTaxSettings",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({
        enabled: false,
        calculationBasedOn: "base",
        shopTaxAddress: { country: "US", city: "Austin" },
        priceBasis: "inclusive",
        rounding: "subtotal",
        taxDisplayShop: "inclusive",
        taxDisplayCart: "exclusive",
        taxTotalDisplay: "single",
        priceDisplaySuffix: " tax included",
        expectedVersion: "revision-token",
      }),
    }),
  );
});

it("keeps the setup screen outside the CMS admin shell for a non-staff session", async () => {
  const { Route } = await import("../src/routes/admin.tax-settings.tsx");
  const session = normalizeSession({
    id: "viewer",
    name: "Viewer",
    email: "viewer@example.test",
    role: "viewer",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useLoaderData").mockReturnValue(null);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Tax settings route has no component");
  }
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
  const html = renderToStaticMarkup(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(CmsAuthProvider, {
        initialSession: session,
        // oxlint-disable-next-line react/no-children-prop
        children: createElement(Screen),
      }),
    }),
  );
  expect(html).toContain("Tax settings require an authenticated CMS staff session.");
  expect(html).not.toContain("Save tax settings");
});
