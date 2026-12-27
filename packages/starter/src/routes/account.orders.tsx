import { DeliveryStatus, shopperDeliverySchema } from "../shopper-delivery.tsx";
import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { PresentedMoney } from "../currency-presentation.tsx";
import { Card, CardContent } from "../components/ui/card.tsx";
import { cmsCheckoutRequest } from "../checkout-host.ts";
import { privateHeaders } from "../checkout-client.ts";
import { StoreShell } from "../store-shell.tsx";
import { getShopperIdentity } from "../shopper-session.ts";
import "./storefront.css";

const checkoutId = z.string().regex(/^checkout-[a-f0-9]{64}$/);
const searchSchema = z.object({
  cursor: checkoutId.optional(),
  orderId: checkoutId.optional(),
  notesCursor: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z#[a-f0-9]{64}$/)
    .optional(),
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
  ...shopperDeliverySchema.shape,
  items: z.array(
    z.object({
      productId: z.string(),
      variantId: z.string(),
      quantity: z.int().positive(),
      backorderedQuantity: z.int().positive().optional(),
      unitAmount: z.int().nonnegative(),
    }),
  ),
});
const orderPage = z.object({
  items: z.array(orderSummary),
  nextCursor: checkoutId.nullable(),
});
const orderNote = z.object({
  noteId: z.string().regex(/^[a-f0-9]{64}$/),
  note: z.string(),
  createdAt: z.iso.datetime(),
});
const orderNotePage = z.object({ items: z.array(orderNote), nextCursor: z.string().nullable() });
const orderDownloads = z.object({
  orderId: checkoutId,
  items: z.array(
    z.object({
      grantId: z.string().regex(/^download-[a-f0-9]{64}$/),
      fileName: z.string(),
      authorizedDownloads: z.int().nonnegative(),
      downloadLimit: z.int().nonnegative(),
      expiresAt: z.iso.datetime().nullable(),
      available: z.boolean(),
    }),
  ),
});

const load = createServerFn({ method: "GET" })
  .validator(searchSchema)
  .handler(async ({ data }) => {
    const request = getRequest();
    let identity: Awaited<ReturnType<typeof getShopperIdentity>>;
    try {
      identity = await getShopperIdentity(request);
    } catch {
      return {
        identityAvailable: true,
        page: null,
        detail: null,
        notes: null,
        downloads: null,
        unavailable: true,
        detailUnavailable: false,
        notesUnavailable: false,
        downloadsUnavailable: false,
      };
    }
    if (!identity) {
      return {
        identityAvailable: false,
        page: null,
        detail: null,
        notes: null,
        downloads: null,
        unavailable: false,
        detailUnavailable: false,
        notesUnavailable: false,
        downloadsUnavailable: false,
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
          notes: null,
          downloads: null,
          unavailable: true,
          detailUnavailable: false,
          notesUnavailable: false,
          downloadsUnavailable: false,
        };
      }
      const listBody: unknown = await listResponse.json();
      const page = z.object({ result: orderPage }).safeParse(listBody);
      if (!page.success) {
        return {
          identityAvailable: true,
          page: null,
          detail: null,
          notes: null,
          downloads: null,
          unavailable: true,
          detailUnavailable: false,
          notesUnavailable: false,
          downloadsUnavailable: false,
        };
      }
      if (!data.orderId) {
        return {
          identityAvailable: true,
          page: page.data.result,
          detail: null,
          notes: null,
          downloads: null,
          unavailable: false,
          detailUnavailable: false,
          notesUnavailable: false,
          downloadsUnavailable: false,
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
          notes: null,
          downloads: null,
          unavailable: false,
          detailUnavailable: true,
          notesUnavailable: false,
          downloadsUnavailable: false,
        };
      }
      const detailBody: unknown = await detailResponse.json();
      const detail = z.object({ result: orderDetail }).safeParse(detailBody);
      if (!detail.success) {
        return {
          identityAvailable: true,
          page: page.data.result,
          detail: null,
          notes: null,
          downloads: null,
          unavailable: false,
          detailUnavailable: true,
          notesUnavailable: false,
          downloadsUnavailable: false,
        };
      }
      const notesResponse = await cmsCheckoutRequest(request, "tancommerceListMyOrderNotes", {
        orderId: data.orderId,
        cursor: data.notesCursor,
        limit: 50,
      });
      const notesBody: unknown = notesResponse.ok
        ? await notesResponse.json().catch(() => null)
        : null;
      const notes = z.object({ result: orderNotePage }).safeParse(notesBody);
      const downloadsResponse = await cmsCheckoutRequest(request, "tancommerceListMyDownloads", {
        orderId: data.orderId,
      });
      const downloadsBody: unknown = downloadsResponse.ok
        ? await downloadsResponse.json().catch(() => null)
        : null;
      const downloads = z.object({ result: orderDownloads }).safeParse(downloadsBody);
      return {
        identityAvailable: true,
        page: page.data.result,
        detail: detail.data.result,
        notes: notes.success ? notes.data.result : null,
        downloads: downloads.success ? downloads.data.result : null,
        unavailable: false,
        detailUnavailable: false,
        notesUnavailable: !notes.success,
        downloadsUnavailable: !downloads.success,
      };
    } catch {
      return {
        identityAvailable: true,
        page: null,
        detail: null,
        notes: null,
        downloads: null,
        unavailable: true,
        detailUnavailable: false,
        notesUnavailable: false,
        downloadsUnavailable: false,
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
  const notePageLink = (cursor: string) => {
    const params = new URLSearchParams();
    if (search.cursor) {
      params.set("cursor", search.cursor);
    }
    if (search.orderId) {
      params.set("orderId", search.orderId);
    }
    params.set("notesCursor", cursor);
    return `?${params.toString()}`;
  };

  return (
    <StoreShell>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 py-10 sm:py-16">
        <a href="/">Back to catalog</a>
        <h1 className="m-0 text-3xl font-semibold tracking-tight sm:text-4xl">Your orders</h1>
        {result.identityAvailable && <a href="/account/subscription">Subscription</a>}
        {!result.identityAvailable ? (
          <Card>
            <CardContent className="flex flex-col gap-3">
              <h2 className="m-0 text-lg font-semibold">No active shopper session</h2>
              <p className="m-0 text-muted-foreground">
                Sign in through the host application or use the secure browser session from guest
                checkout. The host application supplies sign-in, profile details, and address
                management.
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
                          <PresentedMoney
                            value={{ amount: order.amount, currency: order.currency }}
                          />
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
                        <PresentedMoney
                          value={{
                            amount: item.unitAmount,
                            currency: result.detail.currency,
                          }}
                        />
                        {item.backorderedQuantity
                          ? ` · ${item.backorderedQuantity} on backorder`
                          : null}
                      </li>
                    ))}
                  </ul>
                  <p className="m-0 font-medium">
                    Total{" "}
                    <PresentedMoney
                      value={{
                        amount: result.detail.amount,
                        currency: result.detail.currency,
                      }}
                    />
                  </p>
                  <DeliveryStatus delivery={result.detail} />
                  <a href={listLink()}>Back to your orders</a>
                  <section aria-labelledby="customer-order-downloads-title">
                    <h3 id="customer-order-downloads-title">Digital downloads</h3>
                    {result.downloadsUnavailable ? (
                      <p role="status">Downloads are unavailable right now. Try again later.</p>
                    ) : result.downloads?.items.length ? (
                      <ul aria-label="Available digital downloads">
                        {result.downloads.items.map((download) => (
                          <li key={download.grantId}>
                            {download.available ? (
                              <a href={`/api/downloads/${download.grantId}`}>
                                Download {download.fileName}
                              </a>
                            ) : (
                              <span>{download.fileName} is unavailable</span>
                            )}
                            <p>
                              {download.authorizedDownloads} downloads used
                              {download.downloadLimit > 0
                                ? ` of ${download.downloadLimit}`
                                : " · no download limit"}
                              {download.expiresAt ? ` · access expires ${download.expiresAt}` : ""}
                            </p>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p>No digital downloads are available for this order.</p>
                    )}
                  </section>
                  <section aria-labelledby="customer-order-notes-title">
                    <h3 id="customer-order-notes-title">Messages about this order</h3>
                    {result.notesUnavailable ? (
                      <p role="status">
                        Order messages are unavailable right now. Try again later.
                      </p>
                    ) : result.notes?.items.length ? (
                      <ol aria-label="Messages about this order">
                        {result.notes.items.map((note) => (
                          <li key={note.noteId}>
                            <p>{note.note}</p>
                            <time dateTime={note.createdAt}>{note.createdAt}</time>
                          </li>
                        ))}
                      </ol>
                    ) : (
                      <p>No customer messages have been added to this order.</p>
                    )}
                    {result.notes?.nextCursor ? (
                      <a href={notePageLink(result.notes.nextCursor)}>Older messages</a>
                    ) : null}
                  </section>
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
