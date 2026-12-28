import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { createFileRoute, Link, stripSearchParams } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import type { FormEvent } from "react";
import { z } from "zod";
import { privateHeaders } from "../checkout-client.ts";
import { cmsCheckoutRequest } from "../checkout-host.ts";
import "../admin-commerce.css";

const statuses = ["pending", "approved", "rejected", "spam"] as const;
const searchSchema = z.object({
  status: z.enum(statuses).default("pending").catch("pending"),
  product: z.string().trim().min(1).max(256).optional().catch(undefined),
  rating: z.int().min(1).max(5).optional().catch(undefined),
  verifiedOnly: z.boolean().optional().catch(undefined),
  from: z.iso.date().optional().catch(undefined),
  through: z.iso.date().optional().catch(undefined),
  offset: z.int().min(0).max(10_000).default(0).catch(0),
});
const pageSchema = z.object({
  total: z.int().nonnegative(),
  nextOffset: z.int().nonnegative().nullable(),
  reviews: z.array(
    z.object({
      id: z.string(),
      product: z.string(),
      title: z.string().optional(),
      rating: z.number().optional(),
      verifiedBuyer: z.boolean().optional(),
      submittedAt: z.iso.datetime().optional(),
    }),
  ),
});
const load = createServerFn({ method: "GET" })
  .validator(searchSchema)
  .handler(async ({ data }) => {
    const response = await cmsCheckoutRequest(
      getRequest(),
      "tancommerceListProductReviewsForModeration",
      data,
    );
    if (!response.ok) {
      return null;
    }
    return z.object({ result: pageSchema }).parse(await response.json()).result;
  });

export const Route = createFileRoute("/admin/review-moderation")({
  validateSearch: searchSchema,
  search: { middlewares: [stripSearchParams({ status: "pending", offset: 0 })] },
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => load({ data: deps }),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Review moderation · Admin" }] }),
  component: ReviewModeration,
});

function ReviewModeration() {
  const search = Route.useSearch();
  const page = Route.useLoaderData();
  const navigate = Route.useNavigate();

  function filter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const values = Object.fromEntries(form);
    void navigate({
      search: searchSchema.parse({
        ...values,
        verifiedOnly: form.has("verifiedOnly") || undefined,
        rating: Number(values.rating) || undefined,
      }),
    });
  }

  return (
    <AdminShell>
      <div className="cms-commerce-admin">
        <h1>Review moderation</h1>
        <form key={JSON.stringify(search)} onSubmit={filter} aria-label="Review filters">
          <label>
            Status{" "}
            <select name="status" defaultValue={search.status}>
              {statuses.map((status) => (
                <option key={status} value={status}>
                  {status[0]?.toUpperCase() + status.slice(1)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Product ID <input name="product" defaultValue={search.product} maxLength={256} />
          </label>
          <label>
            Rating{" "}
            <select name="rating" defaultValue={search.rating ?? ""}>
              <option value="">Any rating</option>
              {[1, 2, 3, 4, 5].map((rating) => (
                <option key={rating} value={rating}>
                  {rating}
                </option>
              ))}
            </select>
          </label>
          <label>
            Submitted from <input type="date" name="from" defaultValue={search.from} />
          </label>
          <label>
            Submitted through{" "}
            <input type="date" name="through" defaultValue={search.through} min={search.from} />
          </label>
          <label>
            <input type="checkbox" name="verifiedOnly" defaultChecked={search.verifiedOnly} />{" "}
            Verified buyers only
          </label>
          <button type="submit">Apply filters</button>
        </form>
        {!page ? (
          <p role="status">Reviews are unavailable. Check your access and date filters.</p>
        ) : (
          <>
            <p role="status">
              {page.total} matching {page.total === 1 ? "review" : "reviews"}
            </p>
            <ul>
              {page.reviews.map((review) => (
                <li key={review.id}>
                  <Link
                    to="/admin/edit/$collection/$id"
                    params={{ collection: "review", id: review.id }}
                  >
                    {review.title || "Untitled review"}
                  </Link>
                  {" · "}
                  {review.product}
                  {review.rating ? " · " + review.rating + "/5" : ""}
                  {review.verifiedBuyer ? " · Verified buyer" : ""}
                  {review.submittedAt ? " · " + review.submittedAt.slice(0, 10) : ""}
                </li>
              ))}
            </ul>
            <nav aria-label="Review pages">
              {search.offset > 0 && (
                <Link
                  to="/admin/review-moderation"
                  search={{ ...search, offset: Math.max(0, search.offset - 25) }}
                >
                  Previous
                </Link>
              )}
              {page.nextOffset !== null && (
                <Link to="/admin/review-moderation" search={{ ...search, offset: page.nextOffset }}>
                  Next
                </Link>
              )}
            </nav>
          </>
        )}
      </div>
    </AdminShell>
  );
}
