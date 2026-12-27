// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { afterEach, expect, it, vi } from "vite-plus/test";
import "./checkout-host-fixture.ts";

vi.mock("@tanstack/react-router", async (importOriginal) => {
  // oxlint-disable-next-line typescript/consistent-type-imports
  const original = await importOriginal<typeof import("@tanstack/react-router")>();
  return { ...original, useRouter: () => ({ invalidate: () => Promise.resolve() }) };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.sessionStorage.clear();
});

it("submits optional checkout instructions with the confirmed quote", async () => {
  const { Route } = await import("../src/routes/checkout.tsx");
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    version: "f".repeat(64),
    currency: "USD",
    subtotal: 2300,
    payableAmount: 2300,
    items: [
      {
        variantId: "sand",
        quantity: 1,
        unitAmount: 2300,
        lineSubtotal: 2300,
        title: "Mug",
        image: null,
      },
    ],
    adjustments: { shipping: 0, discount: 0, tax: 0 },
    priceChanges: [],
  });
  const fetchMock = vi
    .fn()
    .mockResolvedValue({ ok: false, json: async () => ({ error: { message: "Retry later" } }) });
  vi.stubGlobal("fetch", fetchMock);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Checkout route has no component");
  }
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
  render(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(Screen),
    }),
  );
  const note = screen.getByLabelText("Order notes (optional)");
  expect(note).toHaveProperty("maxLength", 1000);
  fireEvent.change(screen.getByLabelText("Email address"), {
    target: { value: "buyer@example.test" },
  });
  fireEvent.change(note, { target: { value: "  Leave at door  " } });
  const form = note.closest("form");
  if (!form) {
    throw new Error("Checkout form is missing");
  }
  fireEvent.submit(form);
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/cms/v1/ops/tancommerceConfirmCheckout",
      expect.objectContaining({ body: expect.stringContaining('"customerNote":"Leave at door"') }),
    ),
  );
  await waitFor(() => expect(screen.getByText("Retry later")).toBeTruthy());
});
