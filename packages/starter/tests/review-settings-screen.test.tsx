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

function isCheckbox(element: HTMLElement): element is HTMLInputElement {
  return element.tagName === "INPUT" && element.getAttribute("type") === "checkbox";
}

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
    reviewRequestsEnabled: false,
    reviewRequestDelayDays: 7,
    revision: 2,
    pendingReviewCount: 2,
    reviewRequestsAvailable: false,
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
  expect(html).toContain("2 pending reviews");
  expect(html).toContain("/admin/content?collection=review");
  expect(html).toContain('for="product-reviews-enabled"');
  expect(html).toContain('for="product-reviews-verified-only"');
  expect(html).toContain('for="product-reviews-show-verified-label"');
  expect(html).toContain('for="product-reviews-ratings-enabled"');
  expect(html).toContain('for="product-reviews-rating-required"');
  expect(html).toContain('for="product-review-requests-enabled"');
  expect(html).toContain("Send a review request after an order is completed");
  expect(html).toContain('for="product-review-request-delay"');
  expect(html).toContain("Wait days before sending the review request");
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
    reviewRequestsEnabled: true,
    reviewRequestDelayDays: 7,
    revision: 1,
    pendingReviewCount: 0,
    reviewRequestsAvailable: true,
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
        reviewRequestsEnabled: false,
        reviewRequestDelayDays: 7,
        revision: 2,
        reviewRequestsAvailable: false,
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
  const reviewRequestsCheckbox = screen.getByRole("checkbox", {
    name: "Send a review request after an order is completed",
  });
  if (!isCheckbox(reviewRequestsCheckbox)) {
    throw new Error("The review request control is not a checkbox.");
  }
  expect(reviewRequestsCheckbox.checked).toBe(false);
  expect(reviewRequestsCheckbox.disabled).toBe(true);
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

  await waitFor(() => expect(screen.getByText("Review settings saved.")).toBeTruthy());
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
        reviewRequestsEnabled: false,
        reviewRequestDelayDays: 7,
        expectedRevision: 1,
      }),
    }),
  );
});
