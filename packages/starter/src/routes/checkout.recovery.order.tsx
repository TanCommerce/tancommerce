import { DeliveryStatus, shopperDeliverySchema } from "../shopper-delivery.tsx";
import { StoreShell } from "../store-shell.tsx";
import { Card, CardContent } from "../components/ui/card.tsx";
import "./storefront.css";
import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { PresentedMoney } from "../currency-presentation.tsx";
import { z } from "zod";
import { privateHeaders } from "../checkout-client.ts";
import { guestRecoveryRequest } from "../checkout-host.ts";

const load = createServerFn({ method: "GET" }).handler(async () => {
  const request = getRequest();
  const url = new URL("/checkout/recovery/order", request.url);
  const response = await guestRecoveryRequest(new Request(url, { headers: request.headers }));
  if (!response.ok) {
    return null;
  }
  const data: unknown = await response.json();
  return z
    .object({
      orderReference: z.string(),
      ...shopperDeliverySchema.shape,
      currency: z.string(),
      amount: z.int(),
      fulfillmentStatus: z.string(),
      downloads: z
        .array(
          z.object({
            grantId: z.string().regex(/^download-[a-f0-9]{64}$/),
            fileName: z.string(),
            available: z.boolean(),
            downloadLimit: z.int().nonnegative(),
            authorizedDownloads: z.int().nonnegative(),
            expiresAt: z.iso.datetime().nullable(),
          }),
        )
        .optional(),
      items: z.array(
        z.object({
          variantId: z.string(),
          quantity: z.int(),
          backorderedQuantity: z.int().positive().optional(),
          unitAmount: z.int(),
        }),
      ),
    })
    .parse(data);
});

export const Route = createFileRoute("/checkout/recovery/order")({
  loader: () => load(),
  headers: () => privateHeaders,
  head: () => ({
    meta: [
      { title: "Recovered order · TanCommerce" },
      { name: "referrer", content: "no-referrer" },
    ],
  }),
  component: RecoveredOrder,
});

function RecoveredOrder() {
  const order = Route.useLoaderData();
  return (
    <StoreShell>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 py-10 sm:py-16">
        <a href="/checkout/recovery">Guest order recovery</a>
        <h1 className="m-0 text-3xl font-semibold tracking-tight sm:text-4xl">Recovered order</h1>
        {order ? (
          <Card>
            <CardContent className="flex flex-col gap-4">
              <p>{order.orderReference}</p>
              <ul>
                {order.items.map((item) => (
                  <li key={item.variantId}>
                    {item.variantId} × {item.quantity} ·{" "}
                    <PresentedMoney value={{ amount: item.unitAmount, currency: order.currency }} />{" "}
                    each
                    {item.backorderedQuantity
                      ? ` · ${item.backorderedQuantity} on backorder`
                      : null}
                  </li>
                ))}
              </ul>
              {order.downloads?.length ? (
                <section aria-labelledby="recovered-order-downloads">
                  <h2 id="recovered-order-downloads">Digital downloads</h2>
                  <ul>
                    {order.downloads.map((download) => (
                      <li key={download.grantId}>
                        {download.available ? (
                          <a href={`/checkout/recovery/download/${download.grantId}`}>
                            Download {download.fileName}
                          </a>
                        ) : (
                          <span>{download.fileName} is unavailable</span>
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
              <DeliveryStatus delivery={order} />
              <p>
                Total paid{" "}
                <PresentedMoney value={{ amount: order.amount, currency: order.currency }} />
              </p>
              <p>
                {order.fulfillmentStatus === "ready"
                  ? "Your order is ready for fulfillment."
                  : "The store needs to resolve a stock issue with this order."}
              </p>
            </CardContent>
          </Card>
        ) : (
          <Card>
            <CardContent className="flex flex-col gap-4">
              <h2 className="m-0 text-lg font-semibold">No order available</h2>
              <p>Request a new recovery link to access a guest order.</p>
            </CardContent>
          </Card>
        )}
      </div>
    </StoreShell>
  );
}
