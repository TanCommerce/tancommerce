import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CmsAuthProvider } from "@tanstack/cms-ui-react";
import { normalizeSession } from "@tanstack/cms-core";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { afterEach, expect, it, vi } from "vite-plus/test";
import "./checkout-host-fixture.ts";

vi.mock("@tanstack/react-router", async (importOriginal) => {
  // Preserve the module's complete type for the partial Vitest mock.
  // oxlint-disable-next-line typescript/consistent-type-imports
  const original = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...original,
    useRouter: () => ({ invalidate: () => Promise.resolve() }),
    Link: ({ children, to }: { children: React.ReactNode; to: string }) =>
      createElement("a", { href: to }, children),
  };
});

afterEach(() => vi.restoreAllMocks());

it("renders the recovery page inside the CMS admin shell for staff", async () => {
  const { Route } = await import("../src/routes/admin.checkout-recovery.tsx");
  const session = normalizeSession({
    id: "admin",
    name: "Admin",
    email: "admin@example.test",
    role: "admin",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({ items: [], nextCursor: null });
  vi.spyOn(Route, "useSearch").mockReturnValue({ kind: "payment" });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Recovery route has no component");
  }
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });

  const html = renderToStaticMarkup(
    // React's provider types require children in the props when using createElement.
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
  expect(html).toContain("Skip to content");
  expect(html).toContain("Checkout recovery");
  expect(html).toContain("There are no recovery targets.");
  expect(html.match(/<main\b/g)).toHaveLength(1);
});

it("keeps recovery visible to granted staff without content read permission", async () => {
  const { Route } = await import("../src/routes/admin.checkout-recovery.tsx");
  const session = normalizeSession({
    isAuthenticated: true,
    isAdmin: false,
    user: { id: "staff", role: "recovery" },
    role: "recovery",
    permissions: [],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({ items: [], nextCursor: null });
  vi.spyOn(Route, "useSearch").mockReturnValue({ kind: "payment" });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Recovery route has no component");
  }

  const html = renderToStaticMarkup(createElement(Screen));
  expect(html).toContain("Checkout recovery");
  expect(html).toContain("There are no recovery targets.");
  expect(html.match(/<main\b/g)).toHaveLength(1);
});

it("shows no recovery records or retry controls when access is denied", async () => {
  const { Route } = await import("../src/routes/admin.checkout-recovery.tsx");
  const session = normalizeSession({
    isAuthenticated: true,
    isAdmin: false,
    user: { id: "editor", role: "editor" },
    role: "editor",
    permissions: [],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useLoaderData").mockReturnValue(null);
  vi.spyOn(Route, "useSearch").mockReturnValue({ kind: "payment" });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Recovery route has no component");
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
  expect(html).toContain("Checkout recovery requires an authorized CMS session.");
  expect(html).not.toContain("Retry payment");
  expect(html).not.toContain("Checkout recovery targets");
});
