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

it("renders the default stock hold and submits revisioned settings", async () => {
  const { Route } = await import("../src/routes/admin.stock-hold.tsx");
  const session = normalizeSession({
    id: "admin",
    name: "Admin",
    email: "admin@example.test",
    role: "admin",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({ holdStockMinutes: 60, revision: 0 });
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ result: { holdStockMinutes: 30, revision: 1 } }),
  });
  vi.stubGlobal("fetch", fetchMock);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Stock hold settings route has no component");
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

  expect(screen.getByRole("heading", { name: "Stock hold" })).toBeTruthy();
  expect(
    screen.getByText(/A verified provider payment can arrive after the hold expires/),
  ).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>(/Hold stock for unpaid checkouts/).value).toBe(
    "60",
  );
  fireEvent.change(screen.getByLabelText<HTMLInputElement>(/Hold stock for unpaid checkouts/), {
    target: { value: "30" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save stock hold settings" }));

  await waitFor(() => expect(screen.getByText("Stock hold settings saved.")).toBeTruthy());
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/cms/v1/ops/tancommerceSaveStockHoldSettings",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ holdStockMinutes: 30, expectedRevision: 0 }),
    }),
  );
});

it("states that disabling stock holds is unsupported by the oversell-safe checkout", async () => {
  const { Route } = await import("../src/routes/admin.stock-hold.tsx");
  const session = normalizeSession({
    id: "admin",
    name: "Admin",
    email: "admin@example.test",
    role: "admin",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({ holdStockMinutes: 60, revision: 0 });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Stock hold settings route has no component");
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
  expect(
    screen.getByText(/This checkout requires a positive hold duration to prevent overselling/),
  ).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>(/Hold stock for unpaid checkouts/).min).toBe("1");
});
