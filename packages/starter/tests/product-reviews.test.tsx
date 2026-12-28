// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { CatalogProductReviewPage } from "tancommerce/catalog";
import { ProductReviews } from "../src/product-reviews.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function page(
  items: CatalogProductReviewPage["items"],
  current = 1,
  total = items.length,
): CatalogProductReviewPage {
  return {
    items,
    total,
    page: current,
    pageSize: 10,
    pageCount: Math.ceil(total / 10),
  };
}

it("renders only the published review fields and labels the verified purchase", () => {
  render(
    <ProductReviews
      productId="mug"
      initialPage={page([
        {
          id: "review-1",
          title: "Great cup",
          body: "Comfortable to hold.",
          rating: 5,
          verifiedBuyer: true,
        },
      ])}
      loadPage={async () => page([])}
    />,
  );

  expect(screen.getByRole("heading", { name: "Customer reviews" })).toBeTruthy();
  expect(screen.getByText("Great cup")).toBeTruthy();
  expect(screen.getByText("Comfortable to hold.")).toBeTruthy();
  expect(screen.getByRole("img", { name: "5 out of 5 stars" })).toBeTruthy();
  expect(screen.getByText("Verified buyer")).toBeTruthy();
});

it("renders the store reply as text within its review", () => {
  render(
    <ProductReviews
      productId="mug"
      initialPage={page([
        { id: "review-1", body: "A useful cup.", merchantReply: "Thanks <script>" },
        { id: "review-2", body: "Another review." },
      ])}
      loadPage={async () => page([])}
    />,
  );
  expect(screen.getByText("Store reply")).toBeTruthy();
  expect(screen.getByText("Thanks <script>")).toBeTruthy();
  expect(document.querySelector("script")).toBeNull();
});

it("renders approved text reviews without a star rating", () => {
  render(
    <ProductReviews
      productId="mug"
      initialPage={page([{ id: "review-unrated", body: "Good fit." }])}
      loadPage={async () => page([])}
    />,
  );

  expect(screen.getByText("Good fit.")).toBeTruthy();
  expect(screen.queryByRole("img", { name: /out of 5 stars/ })).toBeNull();
});

it("submits shopper review fields and reports the pending moderation state", async () => {
  const request = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          result: { id: "review-1", status: "pending", verifiedBuyer: true },
        }),
        { status: 200 },
      ),
  );
  vi.stubGlobal("fetch", request);
  render(<ProductReviews productId="mug" initialPage={page([])} loadPage={async () => page([])} />);

  fireEvent.change(screen.getByLabelText("Your rating"), { target: { value: "5" } });
  fireEvent.change(screen.getByLabelText("Review title (optional)"), {
    target: { value: "Worth the wait" },
  });
  fireEvent.change(screen.getByLabelText("Your review"), { target: { value: "Fits well." } });
  const submitForm = screen.getByLabelText("Your review").closest("form");
  if (!submitForm) {
    throw new Error("The review form is missing.");
  }
  fireEvent.submit(submitForm);

  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toContain("waiting for staff"),
  );
  expect(request).toHaveBeenCalledWith(
    "/api/cms/v1/ops/tancommerceSubmitProductReview",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({
        productId: "mug",
        rating: 5,
        title: "Worth the wait",
        body: "Fits well.",
      }),
    }),
  );
});

it("accepts a pending review result from a shopper without a verified purchase", async () => {
  const request = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          result: { id: "review-unverified", status: "pending", verifiedBuyer: false },
        }),
        { status: 200 },
      ),
  );
  vi.stubGlobal("fetch", request);
  render(<ProductReviews productId="mug" initialPage={page([])} loadPage={async () => page([])} />);

  fireEvent.change(screen.getByLabelText("Your rating"), { target: { value: "4" } });
  fireEvent.change(screen.getByLabelText("Your review"), { target: { value: "Good quality." } });
  const form = screen.getByLabelText("Your review").closest("form");
  if (!form) {
    throw new Error("The review form is missing.");
  }
  fireEvent.submit(form);

  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toContain("waiting for staff"),
  );
});

it("submits an unrated review when star ratings are optional", async () => {
  const request = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          result: { id: "review-unrated", status: "pending", verifiedBuyer: false },
        }),
        { status: 200 },
      ),
  );
  vi.stubGlobal("fetch", request);
  render(
    <ProductReviews
      productId="mug"
      initialPage={{
        ...page([]),
        reviewsEnabled: true,
        ratingsEnabled: true,
        ratingRequired: false,
      }}
      loadPage={async () => page([])}
    />,
  );

  expect(screen.getByRole("combobox", { name: "Your rating" }).hasAttribute("required")).toBe(
    false,
  );
  fireEvent.change(screen.getByLabelText("Your review"), { target: { value: "Good quality." } });
  const form = screen.getByLabelText("Your review").closest("form");
  if (!form) {
    throw new Error("The review form is missing.");
  }
  fireEvent.submit(form);

  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toContain("waiting for staff"),
  );
  expect(request).toHaveBeenCalledWith(
    "/api/cms/v1/ops/tancommerceSubmitProductReview",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ productId: "mug", body: "Good quality." }),
    }),
  );
});

it("hides rating controls and sends no rating when star ratings are disabled", async () => {
  const request = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          result: { id: "review-no-rating", status: "pending", verifiedBuyer: false },
        }),
        { status: 200 },
      ),
  );
  vi.stubGlobal("fetch", request);
  render(
    <ProductReviews
      productId="mug"
      initialPage={{
        ...page([]),
        reviewsEnabled: true,
        ratingsEnabled: false,
        ratingRequired: true,
      }}
      loadPage={async () => page([])}
    />,
  );

  expect(screen.queryByLabelText("Your rating")).toBeNull();
  fireEvent.change(screen.getByLabelText("Your review"), { target: { value: "No stars needed." } });
  const form = screen.getByLabelText("Your review").closest("form");
  if (!form) {
    throw new Error("The review form is missing.");
  }
  fireEvent.submit(form);

  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toContain("waiting for staff"),
  );
  expect(request).toHaveBeenCalledWith(
    "/api/cms/v1/ops/tancommerceSubmitProductReview",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ productId: "mug", body: "No stars needed." }),
    }),
  );
});

it("shows the purchase eligibility failure and does not claim submission", async () => {
  const request = vi.fn(
    async () =>
      new Response(
        JSON.stringify({ error: { message: "Only a verified purchaser can submit a review." } }),
        { status: 403 },
      ),
  );
  vi.stubGlobal("fetch", request);
  render(<ProductReviews productId="mug" initialPage={page([])} loadPage={async () => page([])} />);

  fireEvent.change(screen.getByLabelText("Your rating"), { target: { value: "4" } });
  fireEvent.change(screen.getByLabelText("Your review"), { target: { value: "Good quality." } });
  fireEvent.click(screen.getByRole("button", { name: "Submit review" }));

  expect((await screen.findByRole("alert")).textContent).toContain(
    "Only a verified purchaser can submit a review.",
  );
  expect(screen.queryByRole("status")).toBeNull();
});

it("loads the next page and keeps review navigation bounded", async () => {
  const loadPage = vi.fn(async (pageNumber: number) =>
    page([{ id: "review-last", body: "Still a good cup.", rating: 4 }], pageNumber, 11),
  );
  render(
    <ProductReviews
      productId="mug"
      initialPage={page([{ id: "review-first", body: "Great cup.", rating: 5 }], 1, 11)}
      loadPage={loadPage}
    />,
  );

  fireEvent.click(screen.getByRole("button", { name: "Next reviews" }));
  expect(await screen.findByText("Still a good cup.")).toBeTruthy();
  expect(loadPage).toHaveBeenCalledWith(2);
  expect(screen.getByText("Page 2 of 2")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Next reviews" }).hasAttribute("disabled")).toBe(true);
});

it("renders an explicit empty state and no review paging controls", () => {
  render(
    <ProductReviews
      productId="mug"
      initialPage={{ items: [], total: 0, page: 1, pageSize: 10, pageCount: 0 }}
      loadPage={async () => ({ items: [], total: 0, page: 1, pageSize: 10, pageCount: 0 })}
    />,
  );

  expect(screen.getByText("No approved reviews yet.")).toBeTruthy();
  expect(screen.queryByRole("navigation", { name: "Review pages" })).toBeNull();
});

it("shows the full rating breakdown on a single review page", () => {
  render(
    <ProductReviews
      productId="mug"
      initialPage={{
        ...page([{ id: "review-1", body: "Good fit." }], 1, 20),
        ratingSummary: {
          averageRating: 4.5,
          count: 20,
          distribution: { 1: 0, 2: 0, 3: 0, 4: 10, 5: 10 },
        },
      }}
      loadPage={async () => page([])}
    />,
  );
  fireEvent.click(screen.getByText("4.5 out of 5 from 20 ratings"));
  const meter = screen.getByRole("meter", { name: "5-star ratings" });
  expect(meter.getAttribute("value")).toBe("10");
  expect(meter.getAttribute("max")).toBe("20");
});
