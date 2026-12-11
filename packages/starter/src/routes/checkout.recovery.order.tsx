import "./storefront.css";
import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { formatMoney } from "tancommerce/money";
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
      currency: z.string(),
      amount: z.int(),
      fulfillmentStatus: z.string(),
      items: z.array(z.object({ variantId: z.string(), quantity: z.int(), unitAmount: z.int() })),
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
    <main className="storefront">
      <a href="/checkout/recovery">Guest order recovery</a>
      <h1>Recovered order</h1>
      {order ? (
        <section>
          <p>{order.orderReference}</p>
          <ul>
            {order.items.map((item) => (
              <li key={item.variantId}>
                {item.variantId} × {item.quantity} ·{" "}
                {formatMoney({ amount: item.unitAmount, currency: order.currency })} each
              </li>
            ))}
          </ul>
          <p>Total paid {formatMoney({ amount: order.amount, currency: order.currency })}</p>
          <p>
            {order.fulfillmentStatus === "ready"
              ? "Your order is ready for fulfillment."
              : "The store needs to resolve a stock issue with this order."}
          </p>
        </section>
      ) : (
        <p>No recovered order is available.</p>
      )}
    </main>
  );
}
