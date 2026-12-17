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

async function renderTaxRates(role: "admin" | "viewer" = "admin") {
  const { Route } = await import("../src/routes/admin.tax-rates.tsx");
  const session = normalizeSession({
    id: role,
    name: role,
    email: `${role}@example.test`,
    role,
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Tax-rate administration route has no component");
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

function csvFile(contents: string) {
  const file = new File(["fixture"], "tax-rates.csv", { type: "text/csv" });
  Object.defineProperty(file, "text", { value: async () => contents });
  return file;
}

function response(result: unknown) {
  return { ok: true, json: async () => ({ result }) };
}

const csv =
  "Country code,State code,Postcode / ZIP,City,Rate %,Tax name,Priority,Compound,Shipping,Tax class\n" +
  "US,CA,*,*,8.25,Sales tax,1,0,1,";

it("previews before importing and reports each CMS operation outcome", async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(response({ status: "ready", count: 1, errors: [] }))
    .mockResolvedValueOnce(response({ status: "imported", count: 1, errors: [] }));
  vi.stubGlobal("fetch", fetchMock);
  await renderTaxRates();

  fireEvent.change(screen.getByLabelText("WooCommerce tax-rate CSV"), {
    target: { files: [csvFile(csv)] },
  });
  fireEvent.click(screen.getByRole("button", { name: "Preview import" }));
  const importButton = await screen.findByRole("button", { name: "Import 1 tax rates" });
  expect(screen.getByRole("status").textContent).toBe("1 tax-rate row passed validation.");

  fireEvent.click(importButton);
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toBe("Imported 1 tax-rate row."),
  );
  expect(fetchMock).toHaveBeenNthCalledWith(
    1,
    "/api/cms/v1/ops/tancommercePreviewTaxRateCsv",
    expect.objectContaining({ method: "POST", body: JSON.stringify({ csv }) }),
  );
  expect(fetchMock).toHaveBeenNthCalledWith(
    2,
    "/api/cms/v1/ops/tancommerceImportTaxRateCsv",
    expect.objectContaining({ method: "POST", body: JSON.stringify({ csv }) }),
  );
});

it("shows validation issues and withholds the import action for invalid CSV", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      response({
        status: "invalid",
        count: 0,
        errors: [{ row: 3, field: "rate", message: "Use at most two decimal places." }],
      }),
    ),
  );
  await renderTaxRates();

  fireEvent.change(screen.getByLabelText("WooCommerce tax-rate CSV"), {
    target: { files: [csvFile(csv)] },
  });
  fireEvent.click(screen.getByRole("button", { name: "Preview import" }));

  expect(await screen.findByText("Row 3, rate: Use at most two decimal places.")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("Found 1 issue. No rates were imported.");
  expect(screen.queryByRole("button", { name: /Import .* tax rates/ })).toBeNull();
});

it("downloads the authorized export without exposing controls to a viewer", async () => {
  urlApiDescriptors = {
    create: Object.getOwnPropertyDescriptor(URL, "createObjectURL"),
    revoke: Object.getOwnPropertyDescriptor(URL, "revokeObjectURL"),
  };
  const createObjectURL = vi.fn(() => "blob:tax-rates");
  const revokeObjectURL = vi.fn();
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeObjectURL });
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const fetchMock = vi.fn().mockResolvedValue(response({ csv, count: 1 }));
  vi.stubGlobal("fetch", fetchMock);
  await renderTaxRates();

  fireEvent.click(screen.getByRole("button", { name: "Export tax rates CSV" }));
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toBe("Downloaded 1 tax-rate row."),
  );
  const request = new URL(String(fetchMock.mock.calls[0]?.[0]));
  expect(request.pathname).toBe("/api/cms/v1/ops/tancommerceExportTaxRates");
  expect(request.searchParams.get("input")).toBe("{}");
  expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ cache: "no-store" });
  expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
  expect(click).toHaveBeenCalled();

  cleanup();
  await renderTaxRates("viewer");
  expect(screen.queryByLabelText("WooCommerce tax-rate CSV")).toBeNull();
  expect(screen.queryByRole("button", { name: "Export tax rates CSV" })).toBeNull();
  expect(screen.getByText("Tax-rate import requires CMS publish permission.")).toBeTruthy();
});
