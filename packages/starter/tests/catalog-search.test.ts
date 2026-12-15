// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vite-plus/test";
import { CatalogSearch } from "../src/catalog-search.tsx";

afterEach(cleanup);

it("lets a shopper submit a product search and clear an existing search", () => {
  render(createElement(CatalogSearch, { search: "mug" }));
  const input = screen.getByRole("searchbox", { name: "Search products" });
  fireEvent.change(input, { target: { value: "stoneware" } });
  expect(screen.getByRole("search")).toBeTruthy();
  const form = document.querySelector("form");
  if (!form) {
    throw new Error("The search control must be a form");
  }
  let submitted: FormData | undefined;
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    submitted = new FormData(form);
  });
  fireEvent.submit(form);
  expect(submitted?.get("q")).toBe("stoneware");
  expect(screen.getByRole("link", { name: "Clear search" }).getAttribute("href")).toBe("/#shop");
});
