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
});

vi.mock("@tanstack/react-router", async (importOriginal) => {
  // oxlint-disable-next-line typescript/consistent-type-imports
  const original = await importOriginal<typeof import("@tanstack/react-router")>();
  return { ...original, useRouter: () => ({ invalidate: () => Promise.resolve() }) };
});

it("renders revisioned marketplace policy controls with accessible labels and status", async () => {
  const { Route } = await import("../src/routes/admin.marketplace-policy.tsx");
  const session = normalizeSession({
    id: "admin",
    name: "Admin",
    email: "admin@example.test",
    role: "admin",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    marketplaceId: "market-a",
    defaultCommissionBps: 3000,
    feeBearer: "platform",
    routing: "payment",
    revision: 2,
    updatedAt: 10,
    updatedBy: "admin",
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Marketplace policy route has no component");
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

  expect(html).toContain("Marketplace policy");
  expect(html).toContain("Revision 2");
  expect(html).toContain('for="default-commission"');
  expect(html).toContain('for="fee-bearer"');
  expect(html).toContain('for="seller-routing"');
  expect(html).toContain('aria-live="polite"');
  expect(html).toContain("Save policy");
});

it("does not render policy controls when the staff policy operation is unavailable", async () => {
  const { Route } = await import("../src/routes/admin.marketplace-policy.tsx");
  const session = normalizeSession({
    isAuthenticated: true,
    isAdmin: false,
    user: { id: "editor", role: "editor" },
    role: "editor",
    permissions: [],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useLoaderData").mockReturnValue(null);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Marketplace policy route has no component");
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

  expect(html).toContain("requires an authorized CMS staff session");
  expect(html).not.toContain("Save policy");
});

it("submits fixed vendor earnings in the revisioned marketplace policy operation", async () => {
  const { Route } = await import("../src/routes/admin.marketplace-policy.tsx");
  const session = normalizeSession({
    id: "admin",
    name: "Admin",
    email: "admin@example.test",
    role: "admin",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    marketplaceId: "market-a",
    defaultCommissionBps: 3000,
    feeBearer: "platform",
    routing: "payment",
    revision: 2,
    updatedAt: 10,
    updatedBy: "admin",
  });
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      result: {
        marketplaceId: "market-a",
        defaultCommissionBps: 3200,
        defaultVendorFixedCommission: { currency: "USD", amount: 750 },
        feeBearer: "platform",
        routing: "payment",
        revision: 3,
        updatedAt: 11,
        updatedBy: "admin",
      },
    }),
  });
  vi.stubGlobal("fetch", fetchMock);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Marketplace policy route has no component");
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
  fireEvent.change(screen.getByLabelText("Default commission type"), {
    target: { value: "fixed" },
  });
  fireEvent.change(screen.getByLabelText("Currency code"), {
    target: { value: "USD" },
  });
  fireEvent.change(screen.getByLabelText("Vendor earnings per unit (minor units)"), {
    target: { value: "750" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save policy" }));

  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toBe("Marketplace policy saved."),
  );
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/cms/v1/ops/tancommerceSetMarketplacePolicy",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({
        expectedRevision: 2,
        defaultCommissionBps: 3000,
        defaultVendorFixedCommission: { currency: "USD", amount: 750 },
        feeBearer: "platform",
        routing: "payment",
      }),
    }),
  );
});
