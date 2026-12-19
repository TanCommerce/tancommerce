// @vitest-environment jsdom
import { createElement } from "react";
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

it("renders accessible stock controls and submits the revisioned settings", async () => {
  const { Route } = await import("../src/routes/admin.stock-display.tsx");
  const session = normalizeSession({
    id: "admin",
    name: "Admin",
    email: "admin@example.test",
    role: "admin",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    hideOutOfStock: false,
    stockDisplayFormat: "always",
    lowStockThreshold: 2,
    revision: 3,
  });
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      result: {
        hideOutOfStock: true,
        stockDisplayFormat: "low_amount",
        lowStockThreshold: 4,
        revision: 4,
      },
    }),
  });
  vi.stubGlobal("fetch", fetchMock);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Stock display settings route has no component");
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

  expect(screen.getByRole("heading", { name: "Stock display" })).toBeTruthy();
  fireEvent.click(
    screen.getByRole("checkbox", {
      name: "Hide out-of-stock products from shop, category, tag, and search results",
    }),
  );
  fireEvent.change(screen.getByLabelText("Stock display format"), {
    target: { value: "low_amount" },
  });
  fireEvent.change(screen.getByLabelText("Low-stock display threshold"), {
    target: { value: "4" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save stock display settings" }));

  await waitFor(() => expect(screen.getByText("Stock display settings saved.")).toBeTruthy());
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/cms/v1/ops/tancommerceSaveStockDisplaySettings",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({
        hideOutOfStock: true,
        stockDisplayFormat: "low_amount",
        lowStockThreshold: 4,
        expectedRevision: 3,
      }),
    }),
  );
});
