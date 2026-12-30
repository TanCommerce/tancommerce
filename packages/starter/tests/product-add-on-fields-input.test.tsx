// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import type { JsonValue } from "@tanstack/cms-core";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { ProductAddOnFieldsInput } from "../src/product-add-on-fields-input.tsx";

vi.mock("@tanstack/cms-ui-react", () => ({
  ImageField: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
    <input
      aria-label="CMS image picker"
      value={value}
      onChange={(event) => onChange(event.currentTarget.value)}
    />
  ),
}));

afterEach(cleanup);

const initial = [{ key: "message", label: "Message", type: "text" }];

function Editor({ disabled = false }: { disabled?: boolean }) {
  const [value, setValue] = useState<JsonValue>(initial);
  return (
    <ProductAddOnFieldsInput
      field={{ name: "fields", label: "Fields", type: "json" }}
      value={value}
      onChange={setValue}
      changed={false}
      disabled={disabled}
    />
  );
}

it("exports, rejects duplicate appends and explicitly replaces field definitions", () => {
  render(<Editor />);
  fireEvent.click(screen.getByRole("button", { name: "Export fields" }));
  const transfer = screen.getByRole("textbox", { name: "Field transfer data" });
  expect(transfer).toHaveProperty("value", expect.stringContaining("tancommerce-product-add-ons"));
  fireEvent.click(screen.getByRole("button", { name: "Append imported fields" }));
  expect(screen.getByRole("status").textContent).toContain("Import rejected");
  fireEvent.click(screen.getByRole("button", { name: "Replace fields with import" }));
  expect(screen.getByRole("status").textContent).toContain("Fields imported");
  expect(screen.getByLabelText("Field definitions")).toHaveProperty(
    "value",
    expect.stringContaining('"key": "message"'),
  );
});

it("keeps invalid imports out of the draft and disables edits for read-only fields", () => {
  render(<Editor disabled />);
  expect(screen.getByLabelText("Field definitions")).toHaveProperty("disabled", true);
  expect(screen.getByRole("button", { name: "Export fields" })).toHaveProperty("disabled", true);
});

it("creates and edits fields and options through the structured CMS controls", () => {
  render(<Editor />);
  fireEvent.change(screen.getByRole("combobox", { name: "Add field" }), {
    target: { value: "choice" },
  });
  const choice = screen.getByRole("group", { name: "New choice" });
  fireEvent.change(within(choice).getByLabelText("Title"), { target: { value: "Gift wrap" } });
  fireEvent.change(within(choice).getByLabelText("Display"), { target: { value: "radio" } });
  fireEvent.click(within(choice).getByRole("button", { name: "Add option" }));
  const options = within(choice).getAllByLabelText("Option label");
  fireEvent.change(options[1], { target: { value: "Box" } });
  const box = within(choice).getByRole("group", { name: "Option 2" });
  fireEvent.click(within(box).getByRole("button", { name: "Add price adjustment" }));
  fireEvent.change(within(box).getByLabelText("Currency code"), { target: { value: "USD" } });
  fireEvent.change(within(box).getByLabelText("Currency minor units"), { target: { value: "-" } });
  fireEvent.change(within(box).getByLabelText("Currency minor units"), {
    target: { value: "-100" },
  });
  expect(screen.getByLabelText("Field definitions")).toHaveProperty(
    "value",
    expect.stringContaining('"label": "Box"'),
  );
  expect(screen.getByLabelText("Field definitions")).toHaveProperty(
    "value",
    expect.stringContaining('"amount": -100'),
  );
  expect(screen.getByRole("group", { name: "Gift wrap" })).toBeTruthy();
});

it("stores the selected CMS media reference on the chosen option only", () => {
  const onChange = vi.fn();
  const value = [
    {
      key: "design",
      label: "Design",
      type: "choice",
      display: "images",
      options: [
        { key: "blue", label: "Blue" },
        { key: "red", label: "Red" },
      ],
    },
  ];
  render(
    <ProductAddOnFieldsInput
      field={{ name: "fields", label: "Fields", type: "json" }}
      value={value}
      onChange={onChange}
      changed={false}
    />,
  );
  fireEvent.change(screen.getByRole("combobox", { name: "Image choice" }), {
    target: { value: JSON.stringify(["design", "red"]) },
  });
  fireEvent.change(screen.getByRole("textbox", { name: "CMS image picker" }), {
    target: { value: "/api/media/red" },
  });
  expect(onChange).toHaveBeenLastCalledWith([
    {
      ...value[0],
      options: [
        { key: "blue", label: "Blue" },
        { key: "red", label: "Red", image: "/api/media/red" },
      ],
    },
  ]);
});

it("converts WooCommerce fields for review before explicitly replacing the draft", () => {
  render(<Editor />);
  const source = screen.getByRole("textbox", {
    name: "WooCommerce edit-context JSON array or decoded _product_addons CSV cell",
  });
  const currency = screen.getByRole("textbox", { name: "Source store currency" });
  fireEvent.change(currency, { target: { value: "USD" } });
  fireEvent.change(source, {
    target: {
      value: JSON.stringify([{ id: 42, name: "Engraving", type: "custom_text", max: 20 }]),
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "Convert to transfer data" }));
  expect(screen.getByRole("status").textContent).toContain("Review");
  expect(screen.getByLabelText("Field definitions")).toHaveProperty(
    "value",
    expect.not.stringContaining("woo-42"),
  );
  fireEvent.click(screen.getByRole("button", { name: "Replace fields with import" }));
  expect(screen.getByLabelText("Field definitions")).toHaveProperty(
    "value",
    expect.stringContaining("woo-42"),
  );
  fireEvent.change(source, { target: { value: '[{"name":"Unknown","type":"unknown"}]' } });
  fireEvent.click(screen.getByRole("button", { name: "Convert to transfer data" }));
  expect(screen.getByRole("status").textContent).toContain("Conversion rejected");
});

it("previews a decoded WooCommerce CSV metadata cell before applying it", () => {
  render(<Editor />);
  fireEvent.change(screen.getByRole("textbox", { name: "Source store currency" }), {
    target: { value: "USD" },
  });
  fireEvent.change(
    screen.getByRole("textbox", {
      name: "WooCommerce edit-context JSON array or decoded _product_addons CSV cell",
    }),
    {
      target: { value: 'a:1:{i:0;a:2:{s:4:"name";s:4:"Note";s:4:"type";s:7:"heading";}}' },
    },
  );
  fireEvent.click(screen.getByRole("button", { name: "Convert to transfer data" }));
  expect(screen.getByRole("status").textContent).toContain("Review");
  fireEvent.click(screen.getByRole("button", { name: "Replace fields with import" }));
  expect(screen.getByLabelText("Field definitions")).toHaveProperty(
    "value",
    expect.stringContaining("Note"),
  );
});
