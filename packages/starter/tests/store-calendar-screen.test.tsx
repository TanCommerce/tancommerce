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
  vi.unstubAllGlobals();
});

vi.mock("@tanstack/react-router", async (importOriginal) => {
  // oxlint-disable-next-line typescript/consistent-type-imports
  const original = await importOriginal<typeof import("@tanstack/react-router")>();
  return { ...original, useRouter: () => ({ invalidate: () => Promise.resolve() }) };
});

it("saves a revisioned store week-start setting through the CMS operation", async () => {
  const { Route } = await import("../src/routes/admin.store-calendar.tsx");
  const session = normalizeSession({
    id: "admin",
    name: "Admin",
    email: "admin@example.test",
    role: "admin",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({ weekStartsOn: 1, version: "4" });
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ result: { weekStartsOn: 6, version: "5" } }),
  });
  vi.stubGlobal("fetch", fetchMock);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Store calendar route has no component");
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
  fireEvent.change(screen.getByLabelText("Week starts on"), { target: { value: "6" } });
  fireEvent.click(screen.getByRole("button", { name: "Save calendar settings" }));

  await waitFor(() => expect(screen.getByText("Store calendar settings saved.")).toBeTruthy());
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/cms/v1/ops/tancommerceSaveStoreCalendarSettings",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ weekStartsOn: 6, expectedVersion: "4" }),
    }),
  );
});
