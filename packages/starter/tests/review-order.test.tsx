// @vitest-environment jsdom
import { createElement } from "react";
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { afterEach, expect, it, vi } from "vite-plus/test";

vi.mock("../src/store-shell.tsx", async () => {
  const { createElement } = await import("react");
  return {
    StoreShell: ({ children }: { children: ReactNode }) => createElement("main", null, children),
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function renderReviewPage(fetchMock: ReturnType<typeof vi.fn>, token = "A".repeat(43)) {
  window.history.replaceState({}, "", `/review-order#${token}`);
  vi.stubGlobal("fetch", fetchMock);
  const { Route } = await import("../src/routes/review-order.tsx");
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("The review request page is missing its component.");
  }
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
  render(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(Screen),
    }),
  );
  return token;
}

it("removes the bearer token from the address and renders variation-specific review controls", async () => {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      result: {
        status: "ready",
        items: [
          {
            productId: "mug",
            variantId: "blue-mug",
            title: "Mug",
            sku: "MUG-BLUE",
          },
        ],
      },
    }),
  });

  const token = await renderReviewPage(fetchMock);
  await screen.findByText("Mug");

  expect(window.location.hash).toBe("");
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/cms/v1/ops/tancommerceGetOrderReviewRequest",
    expect.objectContaining({ method: "POST" }),
  );
  expect(String(fetchMock.mock.calls[0]?.[0])).not.toContain(token);
  expect(screen.getByText("Variation SKU MUG-BLUE")).toBeTruthy();
  expect(screen.getByRole("combobox", { name: "Rating" })).toBeTruthy();
  expect(screen.getByLabelText("Review (optional)")).toBeTruthy();
});

it("explains when partial-refund line eligibility cannot be determined", async () => {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ result: { status: "unsupported_partial_refund", items: [] } }),
  });

  await renderReviewPage(fetchMock);
  expect(
    await screen.findByText(/partial refund.*cannot identify which products remain eligible/i),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Submit selected reviews" })).toBeNull();
});

it("submits selected reviews and lets a shopper skip the remaining products", async () => {
  const token = "B".repeat(43);
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        result: {
          status: "ready",
          items: [
            { productId: "mug", variantId: "blue-mug", title: "Mug", sku: "MUG-BLUE" },
            { productId: "mug", variantId: "red-mug", title: "Mug", sku: "MUG-RED" },
          ],
        },
      }),
    })
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({ result: { status: "complete", submitted: 1 } }),
    });

  await renderReviewPage(fetchMock, token);
  await screen.findAllByText("Mug");
  fireEvent.click(screen.getAllByRole("checkbox", { name: "Review this item" })[1]);
  fireEvent.click(screen.getByRole("button", { name: "Submit selected and skip the rest" }));

  await waitFor(() =>
    expect(screen.getByText("Your review choices have been saved. Thank you.")).toBeTruthy(),
  );
  expect(fetchMock).toHaveBeenNthCalledWith(
    2,
    "/api/cms/v1/ops/tancommerceSubmitOrderReviews",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({
        token,
        finishRemaining: true,
        items: [{ variantId: "blue-mug", rating: 5, body: "" }],
      }),
    }),
  );
  expect(window.location.hash).toBe("");
});
