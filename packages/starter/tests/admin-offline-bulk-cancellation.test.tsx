// @vitest-environment jsdom
import { normalizeSession } from "@tanstack/cms-core";
import { CmsAuthProvider } from "@tanstack/cms-ui-react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import "./checkout-host-fixture.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("requires explicit confirmation and displays each offline cancellation result", async () => {
  const { Route } = await import("../src/routes/admin.offline-payments.tsx");
  const session = normalizeSession({
    id: "staff-1",
    name: "Staff",
    email: "staff@example.test",
    role: "admin",
    permissions: ["content.write", "content.publish"],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  const first = "checkout-" + "a".repeat(64);
  const second = "checkout-" + "b".repeat(64);
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    if (String(url).includes("BulkCancelUnpaidOfflineOrders")) {
      return new Response(
        JSON.stringify({
          result: {
            results: [
              { orderId: first, status: "cancelled" },
              { orderId: second, status: "ineligible" },
            ],
          },
        }),
      );
    }
    return new Response(
      JSON.stringify({
        result: {
          method: "bank_transfer",
          settings: {
            enabled: false,
            title: "Bank transfer",
            description: "",
            instructions: "",
            allowedShippingMethodIds: [],
            revision: 0,
          },
        },
      }),
    );
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Offline payments screen is missing.");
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
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Cancel selected unpaid orders" })).toBeTruthy(),
  );
  const submit = screen.getByRole("button", { name: "Cancel selected unpaid orders" });
  const ids = screen.getByLabelText("Order IDs, one per line (up to 25)");
  const confirm = screen.getByRole("checkbox", { name: /I verified that no funds/ });
  fireEvent.change(ids, { target: { value: first + "\n" + first } });
  expect(submit).toHaveProperty("disabled", true);
  fireEvent.change(ids, { target: { value: first + "\n" + second } });
  fireEvent.click(confirm);
  fireEvent.click(submit);
  await waitFor(() => expect(screen.getByText(first + " · cancelled")).toBeTruthy());
  expect(screen.getByText(second + " · ineligible")).toBeTruthy();
  const call = fetch.mock.calls.find(([url]) =>
    String(url).includes("BulkCancelUnpaidOfflineOrders"),
  );
  expect(JSON.parse(String(call?.[1]?.body)) as unknown).toEqual({
    orderIds: [first, second],
    confirmNoFundsReceived: true,
  });
  expect(confirm).toHaveProperty("checked", false);
});
