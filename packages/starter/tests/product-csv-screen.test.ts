// @vitest-environment jsdom
import { createElement } from "react";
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

let urlApiDescriptors:
  | {
      create: PropertyDescriptor | undefined;
      revoke: PropertyDescriptor | undefined;
    }
  | undefined;

afterEach(() => {
  cleanup();
  if (urlApiDescriptors) {
    if (urlApiDescriptors.create) {
      Object.defineProperty(URL, "createObjectURL", urlApiDescriptors.create);
    } else {
      Reflect.deleteProperty(URL, "createObjectURL");
    }
    if (urlApiDescriptors.revoke) {
      Object.defineProperty(URL, "revokeObjectURL", urlApiDescriptors.revoke);
    } else {
      Reflect.deleteProperty(URL, "revokeObjectURL");
    }
    urlApiDescriptors = undefined;
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function renderProductCsv(role: "admin" | "viewer" = "admin") {
  const { Route } = await import("../src/routes/admin.product-csv.tsx");
  const session = normalizeSession({
    id: role,
    name: role,
    email: `${role}@example.test`,
    role,
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Product CSV administration route has no component");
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

function response(result: unknown) {
  return { ok: true, json: async () => ({ result }) };
}

it("downloads the supported CSV and displays skipped products and omitted fields", async () => {
  urlApiDescriptors = {
    create: Object.getOwnPropertyDescriptor(URL, "createObjectURL"),
    revoke: Object.getOwnPropertyDescriptor(URL, "revokeObjectURL"),
  };
  const createObjectURL = vi.fn(() => "blob:products");
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const fetchMock = vi.fn().mockResolvedValue(
    response({
      csv: "ID,Type,SKU,Name\n,simple,MUG-1,Mug\n",
      count: 1,
      unsupported: [
        { productId: "shirt", title: "Shirt", productType: "variable", reason: "No attributes." },
      ],
      omissions: [
        { productId: "mug", title: "Mug", field: "Images", reason: "Host media adapter." },
      ],
      limitations: ["This slice does not import CSV files."],
    }),
  );
  vi.stubGlobal("fetch", fetchMock);
  await renderProductCsv();

  fireEvent.click(screen.getByRole("button", { name: "Export supported products CSV" }));
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toContain("Downloaded 1 supported product row."),
  );
  expect(screen.getByText(/Shirt \(variable\): No attributes\./)).toBeTruthy();
  expect(screen.getByText(/Mug, Images: Host media adapter\./)).toBeTruthy();
  expect(screen.getByText("This slice does not import CSV files.")).toBeTruthy();
  const request = new URL(String(fetchMock.mock.calls[0]?.[0]));
  expect(request.pathname).toBe("/api/cms/v1/ops/tancommerceExportProductsCsv");
  expect(request.searchParams.get("input")).toBe("{}");
  expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ cache: "no-store" });
  expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
  expect(click).toHaveBeenCalled();

  cleanup();
  await renderProductCsv("viewer");
  expect(screen.queryByRole("button", { name: "Export supported products CSV" })).toBeNull();
  expect(screen.getByText("Product CSV export requires CMS staff read permission.")).toBeTruthy();
});
