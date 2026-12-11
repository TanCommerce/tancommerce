// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { ProductImage } from "../src/product-image.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("renders a CMS-managed product image with its accessible name", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      blob: async () => new Blob(["image"], { type: "image/png" }),
    })),
  );
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: vi.fn(() => "blob:product"),
  });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
  render(createElement(ProductImage, { src: "/api/media/product-image", alt: "Ceramic mug" }));
  const image = await screen.findByRole("img", { name: "Ceramic mug" });
  expect(image.getAttribute("src")).toBe("blob:product");
  expect(fetch).toHaveBeenCalledWith("/api/media/product-image?w=960");
});
