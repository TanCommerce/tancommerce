// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import type { JsonValue } from "@tanstack/cms-core";
import { afterEach, expect, it } from "vite-plus/test";
import { ProductBundleComponentsInput } from "../src/product-bundle-components-input.tsx";

afterEach(cleanup);

function Editor({ disabled = false }: { disabled?: boolean }) {
  const [value, setValue] = useState<JsonValue>([]);
  return (
    <>
      <ProductBundleComponentsInput
        field={{ name: "components", label: "Bundled products", type: "json" }}
        value={value}
        onChange={setValue}
        changed={false}
        disabled={disabled}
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
