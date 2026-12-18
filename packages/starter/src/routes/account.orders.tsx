import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { formatMoney } from "tancommerce/money";
import { Card, CardContent } from "../components/ui/card.tsx";
import { cmsCheckoutRequest } from "../checkout-host.ts";
import { privateHeaders } from "../checkout-client.ts";
import { StoreShell } from "../store-shell.tsx";
import { shopperOwner } from "../shopper-session.ts";
import "./storefront.css";

const checkoutId = z.string().regex(/^checkout-[a-f0-9]{64}$/);
const searchSchema = z.object({
  cursor: checkoutId.optional(),
  orderId: checkoutId.optional(),
});
const orderSummary = z.object({
  orderId: checkoutId,
  orderNumber: z.string(),
  status: z.enum([
    "pending",
    "on-hold",
    "processing",
    "paid",
    "fulfilled",
    "cancelled",
    "refunded",
    "partially_refunded",
  ]),
  paymentStatus: z.enum([
    "unpaid",
    "authorized",
    "paid",
    "no_payment_required",
    "failed",
    "refunded",
    "partially_refunded",
  ]),
  fulfillmentStatus: z.enum(["ready", "exception"]),
  amount: z.int().nonnegative(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  itemCount: z.int().nonnegative(),
});
const orderDetail = orderSummary.extend({
  items: z.array(
    z.object({
      productId: z.string(),
      variantId: z.string(),
      quantity: z.int().positive(),
      unitAmount: z.int().nonnegative(),
    }),
  ),
});
const orderPage = z.object({
  items: z.array(orderSummary),
  nextCursor: checkoutId.nullable(),
});

const load = createServerFn({ method: "GET" })
  .validator(searchSchema)
  .handler(async ({ data }) => {
    const request = getRequest();
    if (!shopperOwner(request)) {
      return {
        identityAvailable: false,
        page: null,
        detail: null,
        unavailable: false,
        detailUnavailable: false,
      };
    }
    try {
      const listResponse = await cmsCheckoutRequest(request, "tancommerceListMyOrders", {
        cursor: data.cursor,
        limit: 25,
      });
      if (!listResponse.ok) {
        return {
          identityAvailable: true,
          page: null,
          detail: null,
          unavailable: true,
          detailUnavailable: false,
        };
      }
      const listBody: unknown = await listResponse.json();
      const page = z.object({ result: orderPage }).safeParse(listBody);
      if (!page.success) {
        return {
          identityAvailable: true,
          page: null,
          detail: null,
          unavailable: true,
          detailUnavailable: false,
        };
      }
      if (!data.orderId) {
        return {
          identityAvailable: true,
          page: page.data.result,
          detail: null,
          unavailable: false,
          detailUnavailable: false,
        };
      }
      const detailResponse = await cmsCheckoutRequest(request, "tancommerceGetMyOrder", {
        orderId: data.orderId,
      });
      if (!detailResponse.ok) {
        return {
          identityAvailable: true,
          page: page.data.result,
          detail: null,
          unavailable: false,
          detailUnavailable: true,
        };
      }
      const detailBody: unknown = await detailResponse.json();
      const detail = z.object({ result: orderDetail }).safeParse(detailBody);
      return {
        identityAvailable: true,
        page: page.data.result,
        detail: detail.success ? detail.data.result : null,
        unavailable: false,
        detailUnavailable: !detail.success,
      };
    } catch {
      return {
        identityAvailable: true,
        page: null,
        detail: null,
        unavailable: true,
        detailUnavailable: false,
      };
    }
  });

export const Route = createFileRoute("/account/orders")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => load({ data: deps }),
  headers: () => privateHeaders,
  head: () => ({
    meta: [{ title: "Your orders · TanCommerce" }, { name: "referrer", content: "no-referrer" }],
  }),
  component: ShopperOrders,
});

function ShopperOrders() {
  const result = Route.useLoaderData();
  const search = Route.useSearch();
  const listLink = () => {
    const params = new URLSearchParams();
    if (search.cursor) {
      params.set("cursor", search.cursor);
    }
    return params.size ? `?${params.toString()}` : "/account/orders";
  };
  const itemLink = (orderId: string) => {
    const params = new URLSearchParams();
    if (search.cursor) {
      params.set("cursor", search.cursor);
    }
    params.set("orderId", orderId);
    return `?${params.toString()}`;
  };

  return (
    <StoreShell>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 py-10 sm:py-16">
        <a href="/">Back to catalog</a>
        <h1 className="m-0 text-3xl font-semibold tracking-tight sm:text-4xl">Your orders</h1>
        {!result.identityAvailable ? (
          <Card>
            <CardContent className="flex flex-col gap-3">
              <h2 className="m-0 text-lg font-semibold">No active checkout session</h2>
              <p className="m-0 text-muted-foreground">
                This starter shows guest orders for the secure browser session used at checkout.
                Sign-in, cross-device access, profile details, and address management are supplied
                by the host application.
              </p>
              <p className="m-0">
                <a href="/checkout/recovery">Find a guest order by email</a>
              </p>
            </CardContent>
          </Card>
        ) : result.unavailable ? (
          <p role="status">Order history is unavailable right now. Try again later.</p>
        ) : result.page ? (
          <>
            {result.page.items.length ? (
              <ul className="m-0 flex list-none flex-col gap-3 p-0" aria-label="Your orders">
                {result.page.items.map((order) => (
                  <li key={order.orderId}>
                    <Card>
                      <CardContent className="flex flex-wrap items-center justify-between gap-4">
                        <div>
                          <h2 className="m-0 text-base font-semibold">
                            <a href={itemLink(order.orderId)}>{order.orderNumber}</a>
                          </h2>
                          <p className="m-0 text-sm text-muted-foreground">
                            {order.status} · {order.paymentStatus} · {order.itemCount} items
                          </p>
                        </div>
                        <p className="m-0 font-medium">
                          {formatMoney({ amount: order.amount, currency: order.currency })}
                        </p>
                      </CardContent>
                    </Card>
                  </li>
                ))}
              </ul>
            ) : (
              <p>No orders are available for this browser session.</p>
            )}
            {result.page.nextCursor ? (
              <a href={`?${new URLSearchParams({ cursor: result.page.nextCursor })}`}>
                Next orders
              </a>
            ) : null}
            {result.detail ? (
              <Card>
                <CardContent className="flex flex-col gap-4">
                  <h2 className="m-0 text-xl font-semibold">Order {result.detail.orderNumber}</h2>
                  <p className="m-0 text-sm text-muted-foreground">
                    {result.detail.status} · {result.detail.paymentStatus} ·{" "}
                    {result.detail.fulfillmentStatus}
                  </p>
                  <ul className="m-0 flex list-disc flex-col gap-2 pl-5">
                    {result.detail.items.map((item, index) => (
                      <li key={`${item.variantId}-${index}`}>
                        {item.variantId} × {item.quantity} ·{" "}
                        {formatMoney({
                          amount: item.unitAmount,
                          currency: result.detail!.currency,
                        })}
                      </li>
                    ))}
                  </ul>
                  <p className="m-0 font-medium">
                    Total{" "}
                    {formatMoney({
                      amount: result.detail.amount,
                      currency: result.detail.currency,
                    })}
                  </p>
                  <a href={listLink()}>Back to your orders</a>
                </CardContent>
              </Card>
            ) : search.orderId && result.detailUnavailable ? (
              <p role="status">This order is unavailable.</p>
            ) : null}
          </>
        ) : (
          <p role="status">Order history is unavailable right now. Try again later.</p>
        )}
      </div>
    </StoreShell>
  );
}
