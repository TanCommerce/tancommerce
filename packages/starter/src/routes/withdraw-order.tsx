import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { privateHeaders } from "../checkout-client.ts";
import { OrderWithdrawalForm } from "../order-withdrawal-form.tsx";
import { StoreShell } from "../store-shell.tsx";

const load = createServerFn({ method: "GET" }).handler(async () => {
  const { hasStorefrontOrderWithdrawal } = await import("../checkout-server.ts");
  return hasStorefrontOrderWithdrawal();
});

export const Route = createFileRoute("/withdraw-order")({
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Order withdrawal · TanCommerce" }] }),
  loader: () => load(),
  component: WithdrawalPage,
});

function WithdrawalPage() {
  const enabled = Route.useLoaderData();
  return (
    <StoreShell>
      <section className="mx-auto flex w-full max-w-xl flex-col gap-6 py-10">
        <h1>Request an order withdrawal</h1>
        {enabled ? (
          <>
            <p>Enter your order details to send a request to the store for review.</p>
            <OrderWithdrawalForm />
          </>
        ) : (
          <p role="status">Online withdrawal requests are unavailable. Please contact the store.</p>
        )}
      </section>
    </StoreShell>
  );
}
