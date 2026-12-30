// @vitest-environment jsdom
import { createElement } from "react";
import { CmsAuthProvider } from "@tanstack/cms-ui-react";
import { normalizeSession } from "@tanstack/cms-core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

vi.mock("@tanstack/react-router", async (importOriginal) => {
  // oxlint-disable-next-line typescript/consistent-type-imports
  const original = await importOriginal<typeof import("@tanstack/react-router")>();
  return { ...original, useRouter: () => ({ invalidate: () => Promise.resolve() }) };
});

it("submits the selected review revisions and reports skipped decisions", async () => {
  const { Route } = await import("../src/routes/admin.review-moderation.tsx");
  const session = normalizeSession({
    id: "admin",
    name: "Admin",
    email: "admin@example.test",
    role: "admin",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({ status: "pending", offset: 0 });
  vi.spyOn(Route, "useNavigate").mockReturnValue(vi.fn());
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    total: 2,
    nextOffset: null,
    reviews: [
      { id: "first", title: "First review", product: "product", revision: 3 },
      { id: "second", title: "Second review", product: "product", revision: 2 },
    ],
  });
  const fetch = vi.fn().mockResolvedValue(
    Response.json({
      result: { updated: 0, skipped: 1, results: [{ id: "first", status: "changed" }] },
    }),
  );
  vi.stubGlobal("fetch", fetch);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Missing review moderation screen");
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

  expect(screen.getByRole("combobox", { name: "Status" })).toBeTruthy();
  expect(screen.getByRole("combobox", { name: "Rating" })).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select First review" }));
  fireEvent.click(screen.getByRole("button", { name: "Approve selected" }));
  await screen.findByText("Updated 0 of 1 reviews. Skipped: First review (changed).");
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("tancommerceModerateProductReviews"),
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ status: "approved", reviews: [{ id: "first", revision: 3 }] }),
    }),
  );
});
