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
  return {
    ...original,
    useRouter: () => ({ invalidate: () => Promise.resolve() }),
    Link: ({ children, to }: { children: React.ReactNode; to: string }) =>
      createElement("a", { href: to }, children),
  };
});

it("renders provider diagnostics with accessible controls and textual status", async () => {
  const { Route } = await import("../src/routes/admin.payment-providers.tsx");
  const session = normalizeSession({
    id: "admin",
    name: "Admin",
    email: "admin@example.test",
    role: "admin",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useLoaderData").mockReturnValue([
    { providerId: "paystack", label: "Paystack sandbox" },
  ]);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Provider diagnostics route has no component");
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

  expect(html).toContain("Payment provider connections");
  expect(html).toContain('<p role="status" aria-live="polite"></p>');
  expect(html).toContain('aria-label="Check connection for Paystack sandbox"');
  expect(html).toContain('<button type="button"');
  expect(html).toContain("Check connection");
  expect(html).toContain("Paystack sandbox");
});

it("announces a readable connection failure without relying on color", async () => {
  const { Route } = await import("../src/routes/admin.payment-providers.tsx");
  const session = normalizeSession({
    id: "admin",
    name: "Admin",
    email: "admin@example.test",
    role: "admin",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useLoaderData").mockReturnValue([
    { providerId: "paystack", label: "Paystack sandbox" },
  ]);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("private upstream failure")));
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Provider diagnostics route has no component");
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

  const button = screen.getByRole("button", { name: "Check connection for Paystack sandbox" });
  button.focus();
  expect(document.activeElement).toBe(button);
  fireEvent.click(button);
  await waitFor(() => {
    expect(screen.getByRole("status").textContent).toContain(
      "The payment provider connection could not be verified.",
    );
  });
  expect(screen.getByRole("status").getAttribute("aria-live")).toBe("polite");
  expect(screen.getByRole("status").textContent).not.toContain("private upstream failure");
});

it("checks provider connection through the CMS operation from the Start screen", async () => {
  const { Route } = await import("../src/routes/admin.payment-providers.tsx");
  const session = normalizeSession({
    id: "admin",
    name: "Admin",
    email: "admin@example.test",
    role: "admin",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useLoaderData").mockReturnValue([
    { providerId: "paystack", label: "Paystack sandbox" },
  ]);
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      result: { providerId: "paystack", label: "Paystack sandbox", status: "authenticated" },
    }),
  });
  vi.stubGlobal("fetch", fetchMock);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Provider diagnostics route has no component");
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
  fireEvent.click(screen.getByRole("button", { name: "Check connection for Paystack sandbox" }));

  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toBe(
      "Paystack sandbox connection authenticated.",
    ),
  );
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/cms/v1/ops/tancommerceCheckPaymentProviderConnection?input=" +
      encodeURIComponent(JSON.stringify({ providerId: "paystack" })),
    { headers: { accept: "application/json" } },
  );
});

it("hides diagnostics and actions when the provider list is unavailable to a denied staff role", async () => {
  const { Route } = await import("../src/routes/admin.payment-providers.tsx");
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
    throw new Error("Provider diagnostics route has no component");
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

  expect(html).toContain("Payment provider diagnostics are unavailable for this session.");
  expect(html).not.toContain("Check connection");
  expect(html).not.toContain("Paystack sandbox");
});
