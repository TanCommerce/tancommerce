// @vitest-environment jsdom
import { createElement } from "react";
import { render, screen, cleanup } from "@testing-library/react";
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
});

it("shows only the aggregate rating and count on the product detail page", async () => {
  const { Route } = await import("../src/routes/products.$productId.tsx");
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    product: {
      id: "mug",
      title: "Stoneware Mug",
      description: "Hand-thrown stoneware",
      image: null,
      variants: [],
      ratingSummary: { averageRating: 4.25, count: 4 },
    },
    priceDisplaySuffix: "",
    taxDisplayMessage: "",
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Product detail route has no component");
  }
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
  render(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(Screen),
    }),
  );

  expect(screen.getByRole("heading", { name: "Stoneware Mug" })).toBeTruthy();
  expect(screen.getByLabelText("4.3 out of 5 stars")).toBeTruthy();
  expect(screen.getByText("· 4 reviews")).toBeTruthy();
  expect(screen.queryByText(/Private review|review body/i)).toBeNull();
});

it("does not show a rating when the product has no approved reviews", async () => {
  const { Route } = await import("../src/routes/products.$productId.tsx");
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    product: {
      id: "plate",
      title: "Ceramic Plate",
      description: "",
      image: null,
      variants: [],
    },
    priceDisplaySuffix: "",
    taxDisplayMessage: "",
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Product detail route has no component");
  }
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
  render(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(Screen),
    }),
  );

  expect(screen.getByRole("heading", { name: "Ceramic Plate" })).toBeTruthy();
  expect(screen.queryByText(/out of 5 stars/)).toBeNull();
});
