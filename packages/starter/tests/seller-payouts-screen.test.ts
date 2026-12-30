import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";
import "./checkout-host-fixture.ts";

vi.mock("@tanstack/react-router", async (importOriginal) => {
  // oxlint-disable-next-line typescript/consistent-type-imports
  const original = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...original,
    Link: ({ children, to }: { children: React.ReactNode; to: string }) =>
      createElement("a", { href: to }, children),
  };
});

async function renderPage(observed: boolean) {
  const { Route } = await import("../src/routes/seller.payouts.tsx");
  vi.spyOn(Route, "useSearch").mockReturnValue({});
  vi.spyOn(Route, "useLoaderData").mockReturnValue(
    observed
      ? {
          status: "observed",
          observedAt: 1_800_000_000_000,
          hasMore: true,
          nextCursor: "po_next",
          payouts: [
            {
              payoutId: "po_one",
              amount: 12_345,
              currency: "USD",
              status: "in_transit",
              method: "standard",
              type: "bank_account",
              createdAt: 1_800_000_000,
              arrivalAt: null,
            },
          ],
        }
      : null,
  );
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Missing seller payouts screen");
  }
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
  return renderToStaticMarkup(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(Screen),
    }),
  );
}

it("renders observed payouts without claiming order settlement", async () => {
  const html = await renderPage(true);
  expect(html).toContain("po_one");
  expect(html).toContain("$123.45");
  expect(html).toContain("in transit");
  expect(html).toContain("Next page");
  expect(html).toContain("do not identify individual order transfers");
}, 90_000);

it("shows a generic unavailable state without exposing provider details", async () => {
  const html = await renderPage(false);
  expect(html).toContain("Payout observations are unavailable");
  expect(html).not.toContain("po_one");
});
