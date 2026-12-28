// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { VariationGallery } from "../src/variation-gallery.tsx";

vi.mock("../src/product-image.tsx", () => ({
  ProductImage: ({ src, alt }: { src: string; alt: string }) => <img src={src} alt={alt} />,
}));

afterEach(cleanup);

it("shows ordered variation media and changes the active image", () => {
  render(
    <VariationGallery
      title="Blue shirt"
      image="/blue.jpg"
      galleryImages={["/side.jpg", "/back.jpg", "/side.jpg"]}
      fallbackImage="/parent.jpg"
    />,
  );
  expect(screen.getByRole("img", { name: "Blue shirt" }).getAttribute("src")).toBe("/blue.jpg");
  expect(screen.getAllByRole("button")).toHaveLength(3);
  fireEvent.click(screen.getByRole("button", { name: "Show variation image 3" }));
  expect(screen.getByRole("img", { name: "Blue shirt" }).getAttribute("src")).toBe("/back.jpg");
  expect(
    screen.getByRole("button", { name: "Show variation image 3" }).getAttribute("aria-pressed"),
  ).toBe("true");
});

it("uses the parent image when variation media is absent", () => {
  const { rerender, container } = render(
    <VariationGallery title="Shirt" fallbackImage="/parent.jpg" />,
  );
  expect(screen.getByRole("img", { name: "Shirt" }).getAttribute("src")).toBe("/parent.jpg");
  rerender(<VariationGallery title="Shirt" fallbackImage={null} />);
  expect(container.childElementCount).toBe(0);
});
