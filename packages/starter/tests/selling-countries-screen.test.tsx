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

it("saves revisioned selling countries through the CMS operation", async () => {
  const { Route } = await import("../src/routes/admin.selling-countries.tsx");
  const session = normalizeSession({
    id: "admin",
    name: "Admin",
    email: "admin@example.test",
    role: "admin",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({ mode: "all", countries: [], version: "4" });
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ result: { mode: "include", countries: ["US", "CA"], version: "5" } }),
  });
  vi.stubGlobal("fetch", fetchMock);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Selling countries route has no component");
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
  fireEvent.change(screen.getByLabelText("Selling policy"), { target: { value: "include" } });
  fireEvent.change(screen.getByLabelText("Country codes"), { target: { value: "US, CA" } });
  fireEvent.click(screen.getByRole("button", { name: "Save selling countries" }));

  await waitFor(() => expect(screen.getByText("Selling countries saved.")).toBeTruthy());
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/cms/v1/ops/tancommerceSaveSellingCountriesSettings",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({
        policy: { mode: "include", countries: ["US", "CA"] },
        expectedVersion: "4",
      }),
    }),
  );
});
