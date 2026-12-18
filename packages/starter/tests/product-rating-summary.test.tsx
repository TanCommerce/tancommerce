// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vite-plus/test";
import { ProductRatingSummary } from "../src/product-rating-summary.tsx";

afterEach(cleanup);

it("announces the aggregate rating and review count accessibly", () => {
  render(<ProductRatingSummary summary={{ averageRating: 4.25, count: 2 }} />);

  expect(screen.getByLabelText("4.3 out of 5 stars")).toBeTruthy();
  expect(screen.getByText("· 2 reviews")).toBeTruthy();
});

it("does not show an aggregate when no approved reviews exist", () => {
  const { container } = render(<ProductRatingSummary />);

  expect(container.innerHTML).toBe("");
});
