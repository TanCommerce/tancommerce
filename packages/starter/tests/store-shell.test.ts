// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { StoreShell } from "../src/store-shell.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("provides shared shop navigation, cart access and footer around page content", () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 401 })),
  );
  render(
    // oxlint-disable-next-line react/no-children-prop -- This .ts test renders without JSX.
    createElement(StoreShell, { products: [], children: createElement("h1", null, "Checkout") }),
  );
  expect(
    within(screen.getByRole("banner"))
      .getByRole("link", { name: "TanCommerce" })
      .getAttribute("href"),
  ).toBe("/");
  expect(
    within(screen.getByRole("banner")).getByRole("button", { name: "Cart, 0 items" }),
  ).toBeTruthy();
  expect(within(screen.getByRole("main")).getByRole("heading", { name: "Checkout" })).toBeTruthy();
  expect(
    within(screen.getByRole("banner")).getByRole("link", { name: "Shop" }).getAttribute("href"),
  ).toBe("/#shop");
  expect(
    within(screen.getByRole("contentinfo"))
      .getByRole("link", { name: "Find an order" })
      .getAttribute("href"),
  ).toBe("/checkout/recovery");
});

it("shows the public store name in the header and footer", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ result: { name: "Clay Shop" } })),
  );
  // oxlint-disable-next-line react/no-children-prop -- This .ts test renders without JSX.
  render(createElement(StoreShell, { children: createElement("h1", null, "Shop") }));
  await waitFor(() =>
    expect(
      within(screen.getByRole("banner")).getByRole("link", { name: "Clay Shop" }),
    ).toBeTruthy(),
  );
  expect(within(screen.getByRole("contentinfo")).getByText("Clay Shop")).toBeTruthy();
});

it("uses the server-rendered name without requesting the profile again", () => {
  const fetchMock = vi.fn<typeof fetch>(async () => new Response(null, { status: 401 }));
  vi.stubGlobal("fetch", fetchMock);
  render(
    createElement(StoreShell, {
      storeName: "Clay Shop",
      // oxlint-disable-next-line react/no-children-prop -- This .ts test renders without JSX.
      children: createElement("h1", null, "Cups"),
    }),
  );
  expect(within(screen.getByRole("banner")).getByRole("link", { name: "Clay Shop" })).toBeTruthy();
  expect(within(screen.getByRole("contentinfo")).getByText("Clay Shop")).toBeTruthy();
  expect(fetchMock.mock.calls.map(([input]) => String(input)).join(" ")).not.toContain(
    "tancommerceGetStoreProfile",
  );
});
