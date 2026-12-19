import { StoreShell } from "../store-shell.tsx";
import { Button } from "../components/ui/button.tsx";
import { Field, FieldLabel } from "../components/ui/field.tsx";
import "./storefront.css";
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { checkoutCommand, privateHeaders } from "../checkout-client.ts";

const reviewRequestResult = z.object({
  status: z.enum(["ready", "complete", "unavailable", "unsupported_partial_refund"]),
  items: z.array(
    z.object({
      productId: z.string(),
      variantId: z.string(),
      title: z.string(),
      sku: z.string(),
      rating: z.number().int().min(1).max(5).optional(),
      body: z.string().optional(),
      submitted: z.boolean().optional(),
    }),
  ),
});
const reviewSubmissionResult = z.object({
  status: z.enum(["submitted", "complete"]),
  submitted: z.number().int().nonnegative(),
});
type ReviewRow = z.infer<typeof reviewRequestResult>["items"][number] & {
  selected: boolean;
  rating: number;
  body: string;
};

export const Route = createFileRoute("/review-order")({
  headers: () => privateHeaders,
  head: () => ({
    meta: [
      { title: "Review your purchase · TanCommerce" },
      { name: "robots", content: "noindex, nofollow, noarchive" },
      { name: "referrer", content: "no-referrer" },
    ],
  }),
  component: OrderReview,
});

function takeLinkToken() {
  const fragment = window.location.hash.slice(1);
  window.history.replaceState(
    window.history.state,
    "",
    window.location.pathname + window.location.search,
  );
  try {
    const token = decodeURIComponent(fragment);
    return /^[A-Za-z0-9_-]{40,100}$/.test(token) ? token : "";
  } catch {
    return "";
  }
}

function OrderReview() {
  const token = useRef("");
  const [rows, setRows] = useState<Array<ReviewRow>>([]);
  const [state, setState] = useState<
    "loading" | "ready" | "complete" | "unavailable" | "unsupported_partial_refund"
  >("loading");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const loadRequest = useCallback(async (linkToken: string) => {
    if (!linkToken) {
      setState("unavailable");
      setRows([]);
      return;
    }
    try {
      const result = await checkoutCommand(
        "tancommerceGetOrderReviewRequest",
        { token: linkToken },
        reviewRequestResult,
      );
      setState(result.status);
      setRows(
        result.items.map((item) => ({
          ...item,
          selected: true,
          rating: item.rating ?? 5,
          body: item.body ?? "",
        })),
      );
    } catch {
      setState("unavailable");
      setRows([]);
    }
  }, []);

  useEffect(() => {
    token.current = takeLinkToken();
    void loadRequest(token.current);
  }, [loadRequest]);

  async function submit(finishRemaining: boolean) {
    if (!token.current || busy) {
      return;
    }
    const selected = rows.filter((row) => row.selected);
    if (selected.length === 0 && !finishRemaining) {
      setMessage("Choose a purchased item or finish without reviewing the remaining items.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const result = await checkoutCommand(
        "tancommerceSubmitOrderReviews",
        {
          token: token.current,
          finishRemaining,
          items: selected.map(({ variantId, rating, body }) => ({ variantId, rating, body })),
        },
        reviewSubmissionResult,
      );
      setMessage(
        finishRemaining || result.status === "complete"
          ? "Your review choices have been saved. Thank you."
          : "Your selected reviews have been saved.",
      );
      if (finishRemaining) {
        setState("complete");
      } else {
        await loadRequest(token.current);
      }
    } catch {
      setMessage(
        "The review link or order is no longer eligible. Reload the page or contact the store.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <StoreShell>
      <section className="mx-auto flex w-full max-w-3xl flex-col gap-6 py-10 sm:py-16">
        <a href="/">Back to catalog</a>
        <div className="flex flex-col gap-2">
          <h1 className="m-0 text-3xl font-semibold tracking-tight sm:text-4xl">
            Review your purchase
          </h1>
          <p className="m-0 text-muted-foreground">
            Your private link shows only products from the eligible order.
          </p>
        </div>
        {state === "loading" ? <p role="status">Loading your order…</p> : null}
        {state === "unavailable" ? (
          <p role="status">This review link is invalid, expired, or no longer available.</p>
        ) : null}
        {state === "unsupported_partial_refund" ? (
          <p role="status">
            This order has a partial refund. The store cannot identify which products remain
            eligible for review, so this link cannot accept reviews.
          </p>
        ) : null}
        {state === "complete" ? (
          <p role="status">There are no remaining products to review. Thank you.</p>
        ) : null}
        {state === "ready" ? (
          <form
            className="flex flex-col gap-5"
            onSubmit={(event) => {
              event.preventDefault();
              void submit(false);
            }}
          >
            {rows.map((row, index) => (
              <fieldset
                key={row.variantId}
                className="flex flex-col gap-3 rounded-lg border border-border p-4"
              >
                <legend className="px-1 font-semibold">{row.title}</legend>
                <p className="m-0 text-sm text-muted-foreground">Variation SKU {row.sku}</p>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={row.selected}
                    disabled={busy}
                    onChange={(event) => {
                      const selected = event.currentTarget.checked;
                      setRows((current) =>
                        current.map((item, itemIndex) =>
                          itemIndex === index ? { ...item, selected } : item,
                        ),
                      );
                    }}
                  />
                  Review this item
                </label>
                {row.selected ? (
                  <>
                    <Field>
                      <FieldLabel htmlFor={`review-rating-${index}`}>Rating</FieldLabel>
                      <select
                        id={`review-rating-${index}`}
                        required
                        value={row.rating}
                        disabled={busy}
                        onChange={(event) => {
                          const rating = Number(event.currentTarget.value);
                          setRows((current) =>
                            current.map((item, itemIndex) =>
                              itemIndex === index ? { ...item, rating } : item,
                            ),
                          );
                        }}
                      >
                        {[5, 4, 3, 2, 1].map((rating) => (
                          <option key={rating} value={rating}>
                            {rating} star{rating === 1 ? "" : "s"}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field>
                      <FieldLabel htmlFor={`review-body-${index}`}>Review (optional)</FieldLabel>
                      <textarea
                        id={`review-body-${index}`}
                        maxLength={10_000}
                        rows={4}
                        value={row.body}
                        disabled={busy}
                        className="min-h-24 w-full rounded-lg border border-border bg-input/50 px-3 py-2 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50"
                        onChange={(event) => {
                          const body = event.currentTarget.value;
                          setRows((current) =>
                            current.map((item, itemIndex) =>
                              itemIndex === index ? { ...item, body } : item,
                            ),
                          );
                        }}
                      />
                    </Field>
                  </>
                ) : null}
              </fieldset>
            ))}
            <div className="flex flex-wrap gap-3">
              <Button type="submit" disabled={busy || rows.length === 0}>
                Submit selected reviews
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => void submit(true)}
              >
                Submit selected and skip the rest
              </Button>
            </div>
          </form>
        ) : null}
        {message ? (
          <p role="status" aria-live="polite">
            {message}
          </p>
        ) : null}
      </section>
    </StoreShell>
  );
}
