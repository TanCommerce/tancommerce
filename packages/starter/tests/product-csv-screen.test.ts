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
  const fetchMock = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
    const path = new URL(String(input), "https://store.example.test").pathname;
    return path.endsWith("/ops/list")
      ? response({ items: [], total: 0 })
      : response({
          csv: "ID,Type,SKU,Name\n,simple,MUG-1,Mug\n",
          count: 1,
          unsupported: [
            {
              productId: "shirt",
              title: "Shirt",
              productType: "variable",
              reason: "No attributes.",
            },
          ],
          omissions: [
            { productId: "mug", title: "Mug", field: "Images", reason: "Host media adapter." },
          ],
          limitations: ["Product import matches existing products by SKU."],
        });
  });
  vi.stubGlobal("fetch", fetchMock);
  await renderProductCsv();

  fireEvent.click(screen.getByRole("button", { name: "Export supported products CSV" }));
  await waitFor(() =>
    expect(screen.getByRole("status", { name: "Product export status" }).textContent).toContain(
      "Downloaded 1 supported product row.",
    ),
  );
  expect(screen.getByText(/Shirt \(variable\): No attributes\./)).toBeTruthy();
  expect(screen.getByText(/Mug, Images: Host media adapter\./)).toBeTruthy();
  expect(screen.getByText("Product import matches existing products by SKU.")).toBeTruthy();
  const exportCall = fetchMock.mock.calls.find(([input]) =>
    new URL(String(input), "https://store.example.test").pathname.endsWith(
      "/tancommerceExportProductsCsv",
    ),
  );
  const request = new URL(String(exportCall?.[0]), "https://store.example.test");
  expect(request.pathname).toBe("/api/cms/v1/ops/tancommerceExportProductsCsv");
  expect(request.searchParams.get("input")).toBe("{}");
  expect(exportCall?.[1]).toMatchObject({ cache: "no-store" });
  expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
  expect(click).toHaveBeenCalled();

  cleanup();
  await renderProductCsv("viewer");
  expect(screen.queryByRole("button", { name: "Export supported products CSV" })).toBeNull();
  expect(screen.getByText("Product CSV export requires CMS staff read permission.")).toBeTruthy();
  expect(
    screen.getByText("Product CSV import requires CMS staff publish permission."),
  ).toBeTruthy();
});

it("previews the selected file and imports the exact previewed bytes", async () => {
  const requests: Array<{ url: URL; options: RequestInit | undefined }> = [];
  const results: Array<unknown> = [
    {
      status: "ready",
      count: 1,
      existing: 0,
      errors: [],
      warnings: [{ row: 2, field: "Upsells", message: "Skipped missing SKU." }],
    },
    {
      status: "imported",
      imported: 1,
      updated: 0,
      skipped: 0,
      errors: [],
      warnings: [{ row: 2, field: "Upsells", message: "Skipped missing SKU." }],
    },
  ];
  let operationCalls = 0;
  const fetchMock = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
    requests.push({ url: new URL(String(input)), options });
    if (new URL(String(input)).pathname.endsWith("/ops/list")) {
      return response({ items: [], total: 0 });
    }
    const result = results[operationCalls++];
    return { ok: true, json: async () => ({ result }) };
  });
  vi.stubGlobal("fetch", fetchMock);
  await renderProductCsv();

  const file = new File(
    ["SKU,Name,Published,Regular price,TanCommerce currency\nMUG-1,Mug,1,1.00,USD"],
    "products.csv",
    {
      type: "text/csv",
    },
  );
  Object.defineProperty(file, "text", {
    configurable: true,
    value: async () =>
      "SKU,Name,Published,Regular price,TanCommerce currency\nMUG-1,Mug,1,1.00,USD",
  });
  fireEvent.change(screen.getByLabelText("WooCommerce product CSV"), { target: { files: [file] } });
  await waitFor(() =>
    expect(screen.getByRole("status", { name: "Product import status" }).textContent).toContain(
      "Preview it before importing.",
    ),
  );

  fireEvent.click(screen.getByRole("button", { name: "Preview product CSV import" }));
  await waitFor(() => expect(screen.getByText(/1 row validated\./)).toBeTruthy());
  expect(screen.getByLabelText("Product CSV import warnings").textContent).toContain(
    "Row 2, Upsells: Skipped missing SKU.",
  );
  const previewRequest = requests.find(({ url }) =>
    url.pathname.endsWith("/tancommercePreviewProductsCsvImport"),
  );
  expect(previewRequest?.url.pathname).toBe("/api/cms/v1/ops/tancommercePreviewProductsCsvImport");
  expect(previewRequest?.options).toMatchObject({ method: "POST", cache: "no-store" });
  expect(JSON.parse(String(previewRequest?.options?.body))).toMatchObject({
    csv: "SKU,Name,Published,Regular price,TanCommerce currency\nMUG-1,Mug,1,1.00,USD",
    updateExisting: false,
  });

  fireEvent.click(screen.getByRole("button", { name: "Import previewed products" }));
  await waitFor(() =>
    expect(screen.getByRole("status", { name: "Product import status" }).textContent).toContain(
      "Imported 1, updated 0, and skipped 0",
    ),
  );
  expect(screen.getByLabelText("Product CSV import warnings").textContent).toContain(
    "Skipped missing SKU.",
  );
  const importRequest = requests.find(({ url }) =>
    url.pathname.endsWith("/tancommerceImportProductsCsv"),
  );
  expect(importRequest?.url.pathname).toBe("/api/cms/v1/ops/tancommerceImportProductsCsv");
  expect(JSON.parse(String(importRequest?.options?.body))).toMatchObject({
    csv: "SKU,Name,Published,Regular price,TanCommerce currency\nMUG-1,Mug,1,1.00,USD",
    updateExisting: false,
  });
});
