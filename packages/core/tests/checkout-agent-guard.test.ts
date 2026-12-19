import { expect, it, vi } from "vite-plus/test";
import { createCartOps } from "../src/cart.ts";

type CheckoutOperationRunner = (input: unknown, context: unknown) => Promise<void>;

function isCheckoutOperationRunner(value: unknown): value is CheckoutOperationRunner {
  return typeof value === "function";
}

async function invokeOperation(run: unknown, input: unknown, context: unknown): Promise<void> {
  if (!isCheckoutOperationRunner(run)) {
    throw new TypeError("CMS operation is not callable.");
  }
  await run(input, context);
}

const checkoutId = "checkout-" + "a".repeat(64);
const operations = [
  ["tancommerceGetCart", {}],
  ["tancommerceSetCartItem", { variantId: "variant", quantity: 1 }],
  ["tancommerceSetCheckoutDestination", { destination: { country: "US" } }],
  ["tancommerceSetCheckoutBillingDestination", { destination: { country: "US" } }],
  ["tancommerceGetCheckoutQuote", {}],
  [
    "tancommerceConfirmCheckout",
    { quoteVersion: "a".repeat(64), requestId: "00000000-0000-4000-8000-000000000000" },
  ],
  ["tancommerceStartCheckout", { checkoutId }],
  ["tancommerceGetCheckoutStatus", { checkoutId }],
  ["tancommerceListMyOrders", {}],
  ["tancommerceGetMyOrder", { orderId: checkoutId }],
  ["tancommerceListMyOrderNotes", { orderId: checkoutId }],
  ["tancommerceCancelCheckout", { checkoutId }],
] as const;

it("denies CMS agent actors before shopper checkout operations resolve ownership or touch storage", async () => {
  const resolveOwner = vi.fn(async () => "shopper-owner");
  const ops = createCartOps("cart", resolveOwner, true);
  const contexts = [
    { actor: "agent", agent: false, apiKeyId: undefined },
    { actor: "api", agent: "agent", apiKeyId: undefined },
    { actor: "api", agent: false, apiKeyId: "api-key" },
  ].map(({ actor, agent, apiKeyId }) => ({
    request: new Request("https://store.example.test/api/cms/v1/ops"),
    actor,
    session: {
      agent,
      isAuthenticated: true,
      isAdmin: true,
      role: "admin",
      user: { id: "agent", role: "admin" },
      scope: { ...(apiKeyId && { apiKeyId }) },
    },
  }));

  for (const [name, input] of operations) {
    const operation = ops.find((candidate) => candidate.name === name);
    if (!operation) {
      throw new Error(`Missing checkout operation ${name}`);
    }
    for (const context of contexts) {
      await expect(invokeOperation(operation.run, input, context)).rejects.toMatchObject({
        code: "UNAUTHORIZED",
      });
    }
  }
  expect(resolveOwner).not.toHaveBeenCalled();
});
