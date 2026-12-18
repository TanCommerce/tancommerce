// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { createTaxClassInput } from "tancommerce/admin";
import type { TaxClassOption, TaxClassOptionQuery } from "tancommerce/admin";

afterEach(cleanup);

const field = { name: "taxClass", label: "Tax class", type: "text" as const };

function renderInput({
  disabled = false,
  loadOptions,
  onChange = vi.fn(),
  value = "",
}: {
  disabled?: boolean;
  loadOptions: Parameters<typeof createTaxClassInput>[0];
  onChange?: (value: unknown) => void;
  value?: string;
}) {
  const Input = createTaxClassInput(loadOptions);
  const view = render(createElement(Input, { field, value, onChange, changed: false, disabled }));
  return { ...view, onChange };
}

it("stores the selected published class slug and offers the standard class", async () => {
  const classes: Array<TaxClassOption> = [{ name: "Reduced rate", slug: "reduced" }];
  const loadOptions = vi.fn(async () => ({ items: classes, nextOffset: classes.length, total: 1 }));
  const onChange = vi.fn();
  renderInput({ loadOptions, onChange });

  fireEvent.click(screen.getByRole("button", { name: "Choose Tax class" }));
  fireEvent.click(await screen.findByRole("option", { name: "Reduced rate (reduced)" }));
  expect(onChange).toHaveBeenCalledWith("reduced");
  expect(screen.getByTestId("tax-class-current").textContent).toBe("Reduced rate (reduced)");

  fireEvent.click(screen.getByRole("button", { name: "Choose Tax class" }));
  fireEvent.click(await screen.findByRole("option", { name: "Standard class" }));
  expect(onChange).toHaveBeenLastCalledWith("");
});

it("retains a saved class that is no longer selectable", async () => {
  const loadOptions = vi.fn(async () => ({ items: [], nextOffset: 0, total: 0 }));
  const onChange = vi.fn();
  renderInput({ loadOptions, onChange, value: "legacy-rate" });

  expect(await screen.findByText("Saved tax class (legacy-rate)")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Choose Tax class" }));
  fireEvent.click(await screen.findByRole("option", { name: "Standard class" }));
  expect(onChange).toHaveBeenCalledWith("");
});

it("shows a visible error when the authorized class query fails and keeps the saved value", async () => {
  const loadOptions = vi.fn(async () => {
    throw new Error("CMS list request failed");
  });
  renderInput({ loadOptions, value: "reduced" });

  fireEvent.click(screen.getByRole("button", { name: "Choose Tax class" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.getByTestId("tax-class-current").textContent).toContain(
    "Saved tax class (reduced)",
  );
});

it("supports keyboard selection of an additional class and the standard class", async () => {
  const loadOptions = vi.fn(async () => ({
    items: [{ name: "Reduced rate", slug: "reduced" }],
    nextOffset: 1,
    total: 1,
  }));
  const onChange = vi.fn();
  renderInput({ loadOptions, onChange });

  fireEvent.click(screen.getByRole("button", { name: "Choose Tax class" }));
  await screen.findByRole("option", { name: "Reduced rate (reduced)" });
  const search = screen.getByRole("combobox", { name: "Tax class search" });
  fireEvent.keyDown(search, { key: "ArrowDown" });
  fireEvent.keyDown(search, { key: "Enter" });
  expect(onChange).toHaveBeenCalledWith("reduced");

  fireEvent.click(screen.getByRole("button", { name: "Choose Tax class" }));
  await screen.findByRole("option", { name: "Standard class" });
  fireEvent.keyDown(screen.getByRole("combobox", { name: "Tax class search" }), {
    key: "Enter",
  });
  expect(onChange).toHaveBeenLastCalledWith("");
});

it("loads additional pages so classes beyond the initial page remain selectable", async () => {
  const classes = Array.from({ length: 21 }, (_, index) => ({
    name: `Class ${index + 1}`,
    slug: `class-${index + 1}`,
  }));
  const loadOptions = vi.fn(async ({ offset, search }: TaxClassOptionQuery) => {
    if (search) {
      const matches = classes.filter((option) => option.slug.includes(search));
      return { items: matches, nextOffset: offset + matches.length, total: matches.length };
    }
    return {
      items: classes.slice(offset, offset + 20),
      nextOffset: Math.min(offset + 20, classes.length),
      total: classes.length,
    };
  });
  const onChange = vi.fn();
  renderInput({ loadOptions, onChange });

  fireEvent.click(screen.getByRole("button", { name: "Choose Tax class" }));
  await screen.findByRole("option", { name: "Class 20 (class-20)" });
  fireEvent.click(screen.getByRole("button", { name: "Load more tax classes" }));
  fireEvent.click(await screen.findByRole("option", { name: "Class 21 (class-21)" }));

  expect(loadOptions).toHaveBeenCalledWith({ limit: 20, offset: 20, search: "" });
  expect(onChange).toHaveBeenCalledWith("class-21");
});

it("does not allow a read-only staff field to open the picker", async () => {
  const loadOptions = vi.fn(async () => ({ items: [], nextOffset: 0, total: 0 }));
  renderInput({ disabled: true, loadOptions });

  const choose = screen.getByRole("button", { name: "Choose Tax class" });
  expect(choose.hasAttribute("disabled")).toBe(true);
  fireEvent.click(choose);
  await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
  expect(loadOptions).not.toHaveBeenCalled();
});
