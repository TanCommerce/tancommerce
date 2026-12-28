import { createFileRoute, Link } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { cmsCheckoutRequest } from "../checkout-host.ts";
import { privateHeaders } from "../checkout-client.ts";
import { shopperDownload, ShopperDownloadList } from "../shopper-downloads.tsx";
import { getShopperIdentity } from "../shopper-session.ts";
import { StoreShell } from "../store-shell.tsx";
import "./storefront.css";

const checkoutId = z.string().regex(/^checkout-[a-f0-9]{64}$/);
const search = z.object({ cursor: checkoutId.optional().catch(undefined) });
const pageSchema = z.object({
  result: z.object({
    orders: z.array(
      z.object({
        orderId: checkoutId,
        orderNumber: z.string(),
        downloads: z.array(shopperDownload),
      }),
    ),
    nextCursor: checkoutId.nullable(),
  }),
});

const load = createServerFn({ method: "GET" })
  .validator(search)
  .handler(async ({ data }) => {
    const request = getRequest();
    try {
      if ((await getShopperIdentity(request))?.kind !== "account") {
        return { status: "account-required" as const };
      }
      const response = await cmsCheckoutRequest(request, "tancommerceListMyDownloadLibrary", data);
      if (response.ok) {
        const page = pageSchema.safeParse(await response.json());
        if (page.success) {
          return { status: "ready" as const, ...page.data.result };
        }
      }
    } catch {
      // Keep the private library unavailable when identity or storage cannot be verified.
    }
    return { status: "unavailable" as const };
  });

export const Route = createFileRoute("/account/downloads")({
  validateSearch: search,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => load({ data: deps }),
  headers: () => ({ ...privateHeaders, "referrer-policy": "no-referrer" }),
  head: () => ({ meta: [{ title: "Your downloads · TanCommerce" }] }),
  component: DownloadLibrary,
});

function DownloadLibrary() {
  const page = Route.useLoaderData();
  const { cursor } = Route.useSearch();
  return (
    <StoreShell>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 py-10 sm:py-16">
        <Link to="/account/orders">Back to your orders</Link>
        <h1 className="m-0 text-3xl font-semibold tracking-tight sm:text-4xl">Your downloads</h1>
        {page.status === "account-required" && <p>Sign in to view downloads across your orders.</p>}
        {page.status === "unavailable" && (
          <p role="status">Downloads are unavailable right now. Try again later.</p>
        )}
        {page.status === "ready" && (
          <>
            {page.orders.length === 0 && <p>No digital downloads on this page.</p>}
            {page.orders.map(({ orderId, orderNumber, downloads }) => (
              <section key={orderId}>
                <h2 className="m-0 text-lg font-semibold">
                  <Link to="/account/orders" search={{ orderId }}>
                    Order {orderNumber}
                  </Link>
                </h2>
                <ShopperDownloadList items={downloads} />
              </section>
            ))}
            {page.nextCursor && (
              <Link to="/account/downloads" search={{ cursor: page.nextCursor }}>
                More orders
              </Link>
            )}
            {cursor && <Link to="/account/downloads">First page</Link>}
          </>
        )}
      </div>
    </StoreShell>
  );
}
