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

it("renders the revisioned store review setting with an accessible control", async () => {
  const { Route } = await import("../src/routes/admin.review-settings.tsx");
  const session = normalizeSession({
    id: "admin",
    name: "Admin",
    email: "admin@example.test",
    role: "admin",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    enabled: true,
    verifiedOwnersOnly: true,
    showVerifiedOwnerLabel: true,
    ratingsEnabled: true,
    ratingRequired: true,
    revision: 2,
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Review settings route has no component");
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

  expect(html).toContain("Review settings");
  expect(html).toContain("revision 2");
  expect(html).toContain('for="product-reviews-enabled"');
  expect(html).toContain('for="product-reviews-verified-only"');
  expect(html).toContain('for="product-reviews-show-verified-label"');
  expect(html).toContain('for="product-reviews-ratings-enabled"');
  expect(html).toContain('for="product-reviews-rating-required"');
  expect(html).toContain('aria-live="polite"');
  expect(html).toContain("Save review settings");
});

it("submits the revisioned store-wide review setting operation", async () => {
  const { Route } = await import("../src/routes/admin.review-settings.tsx");
  const session = normalizeSession({
    id: "admin",
    name: "Admin",
    email: "admin@example.test",
    role: "admin",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    enabled: true,
    verifiedOwnersOnly: true,
    showVerifiedOwnerLabel: true,
    ratingsEnabled: true,
    ratingRequired: true,
    revision: 1,
  });
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      result: {
        enabled: false,
        verifiedOwnersOnly: false,
        showVerifiedOwnerLabel: false,
        ratingsEnabled: false,
        ratingRequired: false,
        revision: 2,
      },
    }),
  });
  vi.stubGlobal("fetch", fetchMock);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Review settings route has no component");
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
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Enable product reviews across the store" }),
  );
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Require a verified purchase to submit a review" }),
  );
  fireEvent.click(
    screen.getByRole("checkbox", {
      name: "Show a verified owner label on reviews from purchasers",
    }),
  );
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Require a star rating when ratings are enabled" }),
  );
  fireEvent.click(screen.getByRole("checkbox", { name: "Enable star ratings on reviews" }));
  fireEvent.click(screen.getByRole("button", { name: "Save review settings" }));

  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toBe("Review settings saved."),
  );
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/cms/v1/ops/tancommerceSaveProductReviewSettings",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({
        enabled: false,
        verifiedOwnersOnly: false,
        showVerifiedOwnerLabel: false,
        ratingsEnabled: false,
        ratingRequired: false,
        expectedRevision: 1,
      }),
    }),
  );
});
