import { createFileRoute, Link } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { formatMoney } from "tancommerce/money";
import { privateHeaders } from "../checkout-client.ts";
import { cmsCheckoutRequest } from "../checkout-host.ts";
import { StoreShell } from "../store-shell.tsx";

const orders = z.object({
  items: z.array(
    z.object({
      orderId: z.string(),
      currency: z.string(),
      sellerShare: z.number().int().nonnegative(),
      shippingShare: z.number().int().nonnegative().optional(),
      taxShare: z.number().int().nonnegative().optional(),
      lines: z.array(
        z.object({
          lineId: z.string(),
          quantity: z.number().int().positive(),
          unitAmount: z.number().int().nonnegative(),
          commission: z.number().int().nonnegative(),
          sellerShare: z.number().int().nonnegative(),
        }),
      ),
    }),
  ),
  nextCursor: z.string().nullable(),
});

const load = createServerFn({ method: "GET" }).handler(async () => {
  const response = await cmsCheckoutRequest(getRequest(), "tancommerceListSellerOrders", {
    limit: 25,
  });
  if (!response.ok) {
    return null;
  }
  const body: unknown = await response.json();
  return z.object({ result: orders }).safeParse(body).data?.result ?? null;
});

export const Route = createFileRoute("/seller/orders")({
  loader: () => load(),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Seller orders · TanCommerce" }] }),
  component: SellerOrders,
});

function SellerOrders() {
  const result = Route.useLoaderData();
  return (
    <StoreShell>
      <main aria-labelledby="seller-orders-title" className="mx-auto w-full max-w-4xl px-4 py-10">
        <h1 id="seller-orders-title" className="text-3xl font-semibold">
          Seller orders
        </h1>
        {result !== null && (
          <nav aria-label="Seller tools" className="flex gap-4">
            <Link to="/seller/coupons" search={{ offset: 0 }} className="underline">
              Seller coupons
            </Link>
            <Link to="/seller/payouts" search={{}} className="underline">
              Seller payouts
            </Link>
          </nav>
        )}
        {result === null ? (
          <p role="status">Seller order access is unavailable for this account.</p>
        ) : result.items.length === 0 ? (
          <p>There are no seller orders to show.</p>
        ) : (
          <ul aria-label="Seller orders" className="mt-6 space-y-4">
            {result.items.map((order) => (
              <li key={order.orderId} className="rounded-lg border p-4">
                <h2 className="font-medium">Order {order.orderId}</h2>
                <p>
                  Allocated seller share:{" "}
                  {formatMoney({
                    amount: order.sellerShare,
                    currency: order.currency,
                  })}
                </p>
                {order.shippingShare !== undefined && order.shippingShare > 0 && (
                  <p>
                    Shipping included:{" "}
                    {formatMoney({ amount: order.shippingShare, currency: order.currency })}
                  </p>
                )}
                {order.taxShare !== undefined && order.taxShare > 0 && (
                  <p>
                    Tax included:{" "}
                    {formatMoney({ amount: order.taxShare, currency: order.currency })}
                  </p>
                )}
                <ul aria-label={`Lines in order ${order.orderId}`} className="mt-3 space-y-2">
                  {order.lines.map((line) => (
                    <li key={line.lineId}>
                      {line.lineId}: {line.quantity} ×{" "}
                      {formatMoney({ amount: line.unitAmount, currency: order.currency })}
                      {" · "}commission{" "}
                      {formatMoney({ amount: line.commission, currency: order.currency })}
                      {" · "}seller share{" "}
                      {formatMoney({ amount: line.sellerShare, currency: order.currency })}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </main>
    </StoreShell>
  );
}
