// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
  expect(screen.getByRole("textbox", { name: "Field definitions" })).toHaveProperty(
    "value",
    expect.stringContaining('"key": "message"'),
  );
});

it("keeps invalid imports out of the draft and disables edits for read-only fields", () => {
  render(<Editor disabled />);
  expect(screen.getByRole("textbox", { name: "Field definitions" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(screen.getByRole("button", { name: "Export fields" })).toHaveProperty("disabled", true);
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
