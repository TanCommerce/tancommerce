// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import type { JsonValue } from "@tanstack/cms-core";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { BundleCatalogOptions } from "../src/product-bundle-components-input.tsx";
import { ProductBundleComponentsInput } from "../src/product-bundle-components-input.tsx";

afterEach(cleanup);

function Editor({
  disabled = false,
  catalog,
}: {
  disabled?: boolean;
  catalog?: BundleCatalogOptions;
}) {
  const [value, setValue] = useState<JsonValue>([]);
  return (
    <>
      <ProductBundleComponentsInput
        field={{ name: "components", label: "Bundled products", type: "json" }}
        value={value}
        onChange={setValue}
        changed={false}
        disabled={disabled}
        catalog={catalog}
      />
      <output data-testid="value">{JSON.stringify(value)}</output>
    </>
  );
}

it("edits component quantities and variants and removes the intended row", () => {
  render(<Editor />);
  fireEvent.click(screen.getByRole("button", { name: "Add component" }));
  fireEvent.click(screen.getByRole("button", { name: "Add component" }));
  const first = screen.getByRole("group", { name: "Component 1" });
  const second = screen.getByRole("group", { name: "Component 2" });
  fireEvent.change(within(second).getByLabelText("Product ID"), { target: { value: "cup" } });
  const ids = within(second).getByLabelText("Allowed variant IDs");
  fireEvent.change(ids, { target: { value: "blue, red" } });
  fireEvent.blur(ids);
  fireEvent.change(within(second).getByLabelText("Minimum quantity"), { target: { value: "2" } });
  fireEvent.click(within(first).getByRole("button", { name: "Remove component" }));
  const remaining = screen.getByRole("group", { name: "Component 1" });
  expect(within(remaining).getByLabelText("Allowed variant IDs")).toHaveProperty(
    "value",
    "blue, red",
  );
  expect(screen.getByTestId("value").textContent).toContain('"variantIds":["blue","red"]');
  expect(screen.getByTestId("value").textContent).toContain('"min":2');
});

it("disables changes for read-only fields", () => {
  render(<Editor disabled />);
  expect(screen.getByRole("button", { name: "Add component" })).toHaveProperty("disabled", true);
});

it("selects a catalog product and restricts its variants", async () => {
  const catalog: BundleCatalogOptions = {
    search: vi.fn(async () => [{ id: "cup", title: "Cup" }]),
    variants: vi.fn(async (_productId, query) =>
      query === "missing"
        ? []
        : [
            { id: "blue", sku: "BLUE" },
            { id: "red", sku: "RED" },
          ],
    ),
  };
  render(<Editor catalog={catalog} />);
  fireEvent.click(screen.getByRole("button", { name: "Add component" }));
  fireEvent.change(screen.getByLabelText("Search catalog products"), { target: { value: "cup" } });
  fireEvent.click(screen.getByRole("button", { name: "Search products" }));
  fireEvent.click(await screen.findByRole("button", { name: "Cup (cup)" }));
  expect(catalog.search).toHaveBeenCalledWith("cup");
  expect(screen.getByLabelText("Product ID")).toHaveProperty("value", "cup");
  fireEvent.click(screen.getByRole("button", { name: "Load variants" }));
  const variantSearch = await screen.findByLabelText(
    "Search variants by title, SKU, or option value",
  );
  fireEvent.change(variantSearch, { target: { value: "missing" } });
  fireEvent.click(screen.getByRole("button", { name: "Search matching variants" }));
  expect(
    await screen.findByText("No matching variants. Try another search or load variants again."),
  ).toBeTruthy();
  expect(screen.getByLabelText("Search variants by title, SKU, or option value")).toBeTruthy();
  fireEvent.change(variantSearch, { target: { value: "red" } });
  fireEvent.click(screen.getByRole("button", { name: "Search matching variants" }));
  await waitFor(() => expect(catalog.variants).toHaveBeenCalledWith("cup", "red"));
  expect(screen.queryByRole("checkbox", { name: "BLUE (BLUE)" })).toBeNull();
  expect(screen.getByRole("checkbox", { name: "RED (RED)" })).toBeTruthy();
  fireEvent.change(variantSearch, { target: { value: "" } });
  fireEvent.click(await screen.findByRole("checkbox", { name: "BLUE (BLUE)" }));
  fireEvent.change(variantSearch, { target: { value: "red" } });
  expect(screen.queryByRole("checkbox", { name: "BLUE (BLUE)" })).toBeNull();
  expect(screen.getByTestId("value").textContent).toContain('"variantIds":["blue"]');
  fireEvent.change(variantSearch, { target: { value: "" } });
  expect(screen.getByRole("checkbox", { name: "BLUE (BLUE)" })).toHaveProperty("checked", true);
  expect(catalog.variants).toHaveBeenCalledWith("cup", undefined);
  expect(screen.getByTestId("value").textContent).toContain('"variantIds":["blue"]');
  fireEvent.click(screen.getByRole("checkbox", { name: "BLUE (BLUE)" }));
  expect(screen.getByTestId("value").textContent).not.toContain("variantIds");
});

it("reports catalog failures without changing the component", async () => {
  const catalog: BundleCatalogOptions = {
    search: vi.fn(async () => {
      throw new Error("Unavailable");
    }),
    variants: vi.fn(async () => []),
  };
  render(<Editor catalog={catalog} />);
  fireEvent.click(screen.getByRole("button", { name: "Add component" }));
  fireEvent.click(screen.getByRole("button", { name: "Search products" }));
  expect((await screen.findByText("Product search is unavailable.")).textContent).toBe(
    "Product search is unavailable.",
  );
  expect(screen.getByLabelText("Product ID")).toHaveProperty("value", "");
});

it("clears variant restrictions when the component product changes", () => {
  render(<Editor />);
  fireEvent.click(screen.getByRole("button", { name: "Add component" }));
  const product = screen.getByLabelText("Product ID");
  fireEvent.change(product, { target: { value: "cup" } });
  const variants = screen.getByLabelText("Allowed variant IDs");
  fireEvent.change(variants, { target: { value: "blue" } });
  fireEvent.blur(variants);
  expect(screen.getByTestId("value").textContent).toContain('"variantIds":["blue"]');
  fireEvent.change(product, { target: { value: "plate" } });
  expect(screen.getByTestId("value").textContent).not.toContain("variantIds");
  expect(screen.getByLabelText("Allowed variant IDs")).toHaveProperty("value", "");
});

it("edits fixed terms for hidden components and clears them when made visible", () => {
  render(<Editor />);
  fireEvent.click(screen.getByRole("button", { name: "Add component" }));
  const visible = screen.getByLabelText("Show to shoppers");
  fireEvent.click(visible);
  const terms = screen.getByLabelText(/Fixed attribute term IDs/);
  fireEvent.change(terms, { target: { value: "blue, large" } });
  fireEvent.blur(terms);
  expect(screen.getByTestId("value").textContent).toContain(
    '"fixedAttributeTermIds":["blue","large"]',
  );
  fireEvent.click(visible);
  expect(screen.getByTestId("value").textContent).not.toContain("fixedAttributeTermIds");
});

it("previews Woo conversion and changes components only after confirmation", () => {
  render(<Editor />);
  fireEvent.change(screen.getByLabelText("WooCommerce bundle product JSON"), {
    target: {
      value: JSON.stringify({
        type: "bundle",
        bundled_items: [
          {
            id: 7,
            product_id: 12,
            quantity_min: 1,
            quantity_max: 1,
            priced_individually: true,
            shipped_individually: false,
            optional: false,
          },
        ],
      }),
    },
  });
  fireEvent.change(screen.getByLabelText("Destination mapping JSON"), {
    target: {
      value: JSON.stringify({
        currency: "USD",
        baseAmount: 0,
        products: { "12": "cup" },
        shipping: { mode: "unassembled" },
      }),
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "Preview bundle conversion" }));
  expect(screen.getByTestId("value").textContent).toBe("[]");
  fireEvent.click(screen.getByRole("button", { name: "Replace components with preview" }));
  expect(screen.getByTestId("value").textContent).toContain('"productId":"cup"');
  fireEvent.change(screen.getByLabelText("Destination mapping JSON"), { target: { value: "{}" } });
  expect(screen.queryByRole("button", { name: "Replace components with preview" })).toBeNull();
});
