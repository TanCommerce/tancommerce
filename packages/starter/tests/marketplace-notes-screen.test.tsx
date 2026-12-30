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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function renderNotes() {
  const { Route } = await import("../src/routes/admin.marketplace-notes.tsx");
  const session = normalizeSession({
    id: "admin",
    name: "Admin",
    email: "admin@example.test",
    role: "admin",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Marketplace notes route has no component");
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
}

it("loads a target and creates a red flag using the server operation", async () => {
  const flag = {
    id: "note-1",
    revision: 1,
    targetType: "seller",
    targetId: "seller-a",
    kind: "flag",
    state: "open",
    body: "Review listing",
    authorName: "Admin",
    at: 100,
  };
  let created = false;
  const fetchMock = vi.fn(async (_url: string, options?: RequestInit) => {
    if (options?.method === "POST") {
      created = true;
      return { ok: true, json: async () => ({ result: flag }) };
    }
    return {
      ok: true,
      json: async () => ({
        result: {
          total: created ? 1 : 0,
          openFlags: created ? 1 : 0,
          notes: created ? [flag] : [],
        },
      }),
    };
  });
  vi.stubGlobal("fetch", fetchMock);
  await renderNotes();
  fireEvent.change(screen.getByLabelText("Target ID"), { target: { value: "seller-a" } });
  fireEvent.click(screen.getByRole("button", { name: "Load private notes" }));
  await screen.findByText("0 notes · 0 open red flags");
  fireEvent.change(screen.getByLabelText("Type"), { target: { value: "flag" } });
  fireEvent.change(screen.getByLabelText("Private text"), { target: { value: "Review listing" } });
  fireEvent.click(screen.getByRole("button", { name: "Add note" }));
  await screen.findByText("Review listing");
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/cms/v1/ops/tancommerceCreateMarketplacePrivateNote",
    expect.objectContaining({ method: "POST", body: expect.stringContaining('"kind":"flag"') }),
  );
  expect(screen.getByRole("button", { name: "Solve flag" })).toBeDefined();
});

it("clears private data when a target cannot be authorized", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));
  await renderNotes();
  fireEvent.change(screen.getByLabelText("Target ID"), { target: { value: "seller-b" } });
  fireEvent.click(screen.getByRole("button", { name: "Load private notes" }));
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toContain("access was denied"),
  );
  expect(screen.queryByLabelText("Private text")).toBeNull();
});

it("opens a product timeline from the vendor rollup", async () => {
  const fetchMock = vi.fn(async (url: string) => {
    if (url.includes("tancommerceListMarketplaceVendorNoteRollup")) {
      return {
        ok: true,
        json: async () => ({
          result: {
            products: [{ productId: "product-a", total: 2, openFlags: 1 }],
            nextOffset: null,
          },
        }),
      };
    }
    return { ok: true, json: async () => ({ result: { total: 0, openFlags: 0, notes: [] } }) };
  });
  vi.stubGlobal("fetch", fetchMock);
  await renderNotes();
  fireEvent.change(screen.getByLabelText("Target ID"), { target: { value: "seller-a" } });
  fireEvent.click(screen.getByRole("button", { name: "Load private notes" }));
  await screen.findByText("Vendor seller-a");
  fireEvent.click(screen.getByRole("button", { name: "Products with notes" }));
  const product = await screen.findByRole("button", {
    name: "product-a · 2 notes · 1 open red flags",
  });
  fireEvent.click(product);
  await screen.findByText("Product product-a");
  expect(fetchMock).toHaveBeenCalledWith(
    expect.stringContaining("tancommerceListMarketplaceVendorNoteRollup"),
    expect.objectContaining({ cache: "no-store" }),
  );
});
