import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod";
import type { CatalogProductReviewPage } from "tancommerce/catalog";
import { Badge } from "./components/ui/badge.tsx";
import { Button } from "./components/ui/button.tsx";
import { Field, FieldDescription, FieldLabel } from "./components/ui/field.tsx";
import { Input } from "./components/ui/input.tsx";
import { CheckoutRequestError, checkoutCommand } from "./checkout-client.ts";

const submissionResult = z.object({
  id: z.string(),
  status: z.literal("pending"),
  verifiedBuyer: z.boolean(),
});

export function ProductReviews({
  productId,
  initialPage,
  loadPage,
}: {
  productId: string;
  initialPage: CatalogProductReviewPage;
  loadPage: (page: number) => Promise<CatalogProductReviewPage>;
}) {
  const [reviewPage, setReviewPage] = useState(initialPage);
  const summary = reviewPage.ratingsEnabled !== false ? reviewPage.ratingSummary : undefined;
  const [loadingPage, setLoadingPage] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [pageError, setPageError] = useState("");
  const [submissionError, setSubmissionError] = useState("");
  const [submissionMessage, setSubmissionMessage] = useState("");
  const form = useRef<HTMLFormElement>(null);

  async function changePage(page: number) {
    setLoadingPage(true);
    setPageError("");
    try {
      setReviewPage(await loadPage(page));
    } catch {
      setPageError("Reviews could not be loaded. Please try again.");
    } finally {
      setLoadingPage(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form.current) {
      return;
    }
    const values = new FormData(form.current);
    const rawRating = String(values.get("rating") ?? "");
    const rating = rawRating ? Number(rawRating) : undefined;
    const title = String(values.get("title") ?? "").trim();
    const body = String(values.get("body") ?? "").trim();
    setSubmitting(true);
    setSubmissionError("");
    setSubmissionMessage("");
    try {
      await checkoutCommand(
        "tancommerceSubmitProductReview",
        {
          productId,
          ...(reviewPage.ratingsEnabled !== false && rating !== undefined ? { rating } : null),
          ...(title ? { title } : null),
          body,
        },
        submissionResult,
      );
      form.current.reset();
      setSubmissionMessage("Thanks. Your review is waiting for staff approval.");
    } catch (error) {
      setSubmissionError(
        error instanceof CheckoutRequestError
          ? error.message
          : "Your review could not be submitted. Please try again.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  if (reviewPage.reviewsEnabled === false) {
    return null;
  }

  return (
    <section className="mt-12 border-t border-border pt-10" aria-labelledby="product-reviews-title">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="product-reviews-title" className="m-0 text-2xl font-semibold tracking-tight">
            Customer reviews
          </h2>
          <p className="mb-0 mt-2 text-sm text-muted-foreground">
            {reviewPage.total === 0
              ? "No approved reviews yet."
              : `${reviewPage.total} approved ${reviewPage.total === 1 ? "review" : "reviews"}.`}
          </p>
        </div>
      </div>

      {summary && (
        <details className="mb-6 rounded-lg border border-border p-4">
          <summary className="cursor-pointer font-medium">
            {summary.averageRating.toFixed(1)} out of 5 from {summary.count}{" "}
            {summary.count === 1 ? "rating" : "ratings"}
          </summary>
          <ul className="mb-0 mt-3 grid gap-2 text-sm">
            {([5, 4, 3, 2, 1] as const).map((stars) => (
              <li key={stars} className="grid grid-cols-[4rem_1fr_2rem] items-center gap-3">
                <span>
                  {stars} {stars === 1 ? "star" : "stars"}
                </span>
                <meter
                  className="w-full"
                  min={0}
                  max={summary.count}
                  value={summary.distribution[stars]}
                  aria-label={`${stars}-star ratings`}
                />
                <span>{summary.distribution[stars]}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {reviewPage.items.length > 0 && (
        <div className="divide-y divide-border">
          {reviewPage.items.map((review) => (
            <article key={review.id} className="py-6 first:pt-0">
              <div className="mb-3 flex flex-wrap items-center gap-3">
                {reviewPage.ratingsEnabled !== false && review.rating !== undefined && (
                  <span
                    role="img"
                    aria-label={`${review.rating} out of 5 stars`}
                    className="text-sm tracking-wide text-amber-600"
                  >
                    {"★".repeat(review.rating)}
                    {"☆".repeat(5 - review.rating)}
                  </span>
                )}
                {review.verifiedBuyer && <Badge variant="secondary">Verified buyer</Badge>}
              </div>
              {review.title && <h3 className="m-0 mb-2 text-base font-semibold">{review.title}</h3>}
              <p className="m-0 whitespace-pre-wrap text-sm leading-6 text-foreground">
                {review.body}
              </p>
              {review.merchantReply && (
                <div className="mt-4 border-l-2 border-border pl-4">
                  <p className="m-0 text-sm font-semibold">Store reply</p>
                  <p className="m-0 whitespace-pre-wrap text-sm leading-6 text-muted-foreground">
                    {review.merchantReply}
                  </p>
                </div>
              )}
            </article>
          ))}
        </div>
      )}

      {pageError && (
        <p role="alert" className="text-sm text-destructive">
          {pageError}
        </p>
      )}
      {reviewPage.pageCount > 1 && (
        <nav className="mt-6 flex items-center justify-between gap-3" aria-label="Review pages">
          <Button
            type="button"
            variant="outline"
            disabled={loadingPage || reviewPage.page <= 1}
            onClick={() => void changePage(reviewPage.page - 1)}
          >
            Previous reviews
          </Button>
          <span className="text-sm text-muted-foreground" aria-live="polite">
            Page {reviewPage.page} of {reviewPage.pageCount}
          </span>
          <Button
            type="button"
            variant="outline"
            disabled={loadingPage || reviewPage.page >= reviewPage.pageCount}
            onClick={() => void changePage(reviewPage.page + 1)}
          >
            Next reviews
          </Button>
        </nav>
      )}

      <div className="mt-10 max-w-2xl border-t border-border pt-8">
        <h3 className="m-0 text-lg font-semibold">Write a review</h3>
        <p className="mb-5 mt-2 text-sm text-muted-foreground">
          New reviews follow this store&apos;s purchase policy and appear after staff approval.
        </p>
        <form
          ref={form}
          className="grid gap-4"
          onSubmit={(event) => {
            void submit(event);
          }}
        >
          {reviewPage.ratingsEnabled !== false && (
            <Field>
              <FieldLabel htmlFor="review-rating">Your rating</FieldLabel>
              <select
                id="review-rating"
                name="rating"
                required={reviewPage.ratingRequired !== false}
                defaultValue=""
                className="min-h-10 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground"
              >
                <option value="" disabled={reviewPage.ratingRequired !== false}>
                  {reviewPage.ratingRequired === false ? "No rating" : "Choose a rating"}
                </option>
                <option value="5">5 — Excellent</option>
                <option value="4">4 — Good</option>
                <option value="3">3 — Average</option>
                <option value="2">2 — Poor</option>
                <option value="1">1 — Very poor</option>
              </select>
            </Field>
          )}
          <Field>
            <FieldLabel htmlFor="review-title">Review title (optional)</FieldLabel>
            <Input id="review-title" name="title" maxLength={300} />
          </Field>
          <Field>
            <FieldLabel htmlFor="review-body">Your review</FieldLabel>
            <textarea
              id="review-body"
              name="body"
              required
              minLength={1}
              maxLength={10_000}
              rows={5}
              className="min-h-28 w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/30"
            />
            <FieldDescription>Share details that could help another shopper.</FieldDescription>
          </Field>
          <div>
            <Button type="submit" disabled={submitting}>
              {submitting ? "Submitting…" : "Submit review"}
            </Button>
          </div>
        </form>
        {submissionMessage && (
          <p role="status" className="mt-4 text-sm text-muted-foreground">
            {submissionMessage}
          </p>
        )}
        {submissionError && (
          <p role="alert" className="mt-4 text-sm text-destructive">
            {submissionError}
          </p>
        )}
      </div>
    </section>
  );
}
