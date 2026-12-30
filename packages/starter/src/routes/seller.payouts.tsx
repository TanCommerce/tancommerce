import { createFileRoute, Link } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { formatMoney } from "tancommerce/money";
import { z } from "zod";
import { privateHeaders } from "../checkout-client.ts";
import { cmsCheckoutRequest } from "../checkout-host.ts";
import { StoreShell } from "../store-shell.tsx";

const searchSchema = z.object({
  after: z
    .string()
    .regex(/^po_[a-zA-Z0-9]+$/)
    .max(256)
    .optional()
    .catch(undefined),
});
const seconds = z.int().positive().max(8_640_000_000_000);
const payoutPage = z
  .discriminatedUnion("status", [
    z.object({ status: z.literal("unavailable") }),
    z.object({
      status: z.literal("observed"),
      observedAt: z.int().positive().max(8_640_000_000_000_000),
      hasMore: z.boolean(),
      nextCursor: z
        .string()
        .regex(/^po_[a-zA-Z0-9]+$/)
        .max(256)
        .nullable(),
      payouts: z
        .array(
          z.object({
            payoutId: z.string().regex(/^po_[a-zA-Z0-9]+$/),
            amount: z.int().safe(),
            currency: z.string().regex(/^[A-Z]{3}$/),
            status: z.enum(["pending", "in_transit", "paid", "failed", "canceled"]),
            method: z.enum(["standard", "instant"]),
            type: z.enum(["bank_account", "card", "fpx"]),
            createdAt: seconds,
            arrivalAt: seconds.nullable(),
          }),
        )
        .max(25),
    }),
  ])
  .refine(
    (page) =>
      page.status !== "observed" ||
      (page.hasMore === Boolean(page.nextCursor) &&
        new Set(page.payouts.map((payout) => payout.payoutId)).size === page.payouts.length &&
        (!page.hasMore || page.payouts.at(-1)?.payoutId === page.nextCursor)),
  );

const load = createServerFn({ method: "GET" })
  .validator(searchSchema)
  .handler(async ({ data }) => {
    const response = await cmsCheckoutRequest(getRequest(), "tancommerceListSellerPayouts", {
      limit: 25,
      ...(data.after ? { cursor: data.after } : null),
    });
    if (!response.ok) {
      return null;
    }
    return z.object({ result: payoutPage }).safeParse(await response.json()).data?.result ?? null;
  });

export const Route = createFileRoute("/seller/payouts")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => load({ data: deps }),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Seller payouts · TanCommerce" }] }),
  component: SellerPayouts,
});

function utcDate(secondsSinceEpoch: number) {
  return new Date(secondsSinceEpoch * 1000).toISOString().slice(0, 10);
}

function SellerPayouts() {
  const page = Route.useLoaderData();
  const { after } = Route.useSearch();
  return (
    <StoreShell>
      <main aria-labelledby="seller-payouts-title" className="mx-auto w-full max-w-4xl px-4 py-10">
        <h1 id="seller-payouts-title" className="text-3xl font-semibold">
          Seller payouts
        </h1>
        <Link to="/seller/orders" className="underline">
          Seller orders
        </Link>
        <p>
          Stripe reports payouts for the connected account. These records do not identify individual
          order transfers.
        </p>
        {!page || page.status === "unavailable" ? (
          <p role="status">Payout observations are unavailable for this account.</p>
        ) : (
          <>
            <p>Observed at {new Date(page.observedAt).toISOString()}.</p>
            {page.payouts.length ? (
              <ul aria-label="Payout observations" className="mt-6 space-y-4">
                {page.payouts.map((payout) => (
                  <li key={payout.payoutId} className="rounded-lg border p-4">
                    <h2 className="font-medium">{payout.payoutId}</h2>
                    <p>
                      {formatMoney({ amount: payout.amount, currency: payout.currency })} ·{" "}
                      {payout.status.replaceAll("_", " ")}
                    </p>
                    <p>
                      {payout.method} · {payout.type.replaceAll("_", " ")} · Created{" "}
                      {utcDate(payout.createdAt)} UTC
                    </p>
                    {payout.arrivalAt !== null && (
                      <p>Expected arrival {utcDate(payout.arrivalAt)} UTC</p>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p>No payouts were returned for this page.</p>
            )}
            <nav aria-label="Payout pages" className="mt-4 flex gap-4">
              {after && (
                <Link to="/seller/payouts" search={{}} className="underline">
                  First page
                </Link>
              )}
              {page.hasMore && page.nextCursor && (
                <Link
                  to="/seller/payouts"
                  search={{ after: page.nextCursor }}
                  className="underline"
                >
                  Next page
                </Link>
              )}
            </nav>
          </>
        )}
      </main>
    </StoreShell>
  );
}
