// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { GuestProductLists } from "../src/guest-product-lists.tsx";
import { readGuestProductLists, writeGuestProductLists } from "../src/guest-product-lists.ts";

const list = { id: "123e4567-e89b-42d3-a456-426614174000", name: "Gifts", productIds: ["cup"] };

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

it("edits browser lists locally and adds a selected product", async () => {
  expect(writeGuestProductLists([list])).toBe(true);
  render(<GuestProductLists product="plate" />);
  fireEvent.click(await screen.findByRole("button", { name: "Add selected product" }));
  expect(readGuestProductLists()[0].productIds).toEqual(["cup", "plate"]);
  fireEvent.click(screen.getByRole("button", { name: "Rename browser list" }));
  fireEvent.change(screen.getByLabelText("List name"), { target: { value: "Table" } });
  fireEvent.click(screen.getByRole("button", { name: "Save name" }));
  expect(readGuestProductLists()[0].name).toBe("Table");
  fireEvent.click(screen.getByRole("button", { name: "Remove cup" }));
  expect(readGuestProductLists()[0].productIds).toEqual(["plate"]);
});

it("keeps local lists when an account import fails and removes them only after confirmation", async () => {
  writeGuestProductLists([list]);
  const onImport = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  render(<GuestProductLists onImport={onImport} />);
  const button = await screen.findByRole("button", { name: "Move to account" });
  fireEvent.click(button);
  await waitFor(() => expect(onImport).toHaveBeenCalledTimes(1));
  expect(readGuestProductLists()).toEqual([list]);
  fireEvent.click(button);
  await waitFor(() => expect(readGuestProductLists()).toEqual([]));
  expect(onImport).toHaveBeenCalledWith(list);
});

it("rejects invalid storage and reports write failures", () => {
  window.localStorage.setItem("tancommerce-guest-product-lists", '{"unexpected":true}');
  expect(readGuestProductLists()).toEqual([]);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("disabled");
  });
  expect(writeGuestProductLists([list])).toBe(false);
});
