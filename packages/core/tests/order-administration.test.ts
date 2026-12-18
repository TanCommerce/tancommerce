import { commitDocument, publicContext } from "@tanstack/cms-core/server";
import type { CmsOpContext } from "@tanstack/cms-core";
import { expect, it, vi } from "vite-plus/test";
import { createCartOps } from "../src/cart.ts";
import { orderAdministrationOps } from "../src/order-administration-ops.ts";
import { context } from "./checkout-fixture.ts";

type OrderOverrides = Partial<{
  orderNumber: string;
  customerEmail: string;
  amount: number;
  currency: string;
  items: Array<{ variantId: string; quantity: number; unitAmount: number }>;
  status:
    | "pending"
    | "on-hold"
    | "processing"
    | "paid"
    | "fulfilled"
    | "cancelled"
    | "refunded"
    | "partially_refunded";
  paymentStatus:
    | "unpaid"
    | "authorized"
    | "paid"
    | "no_payment_required"
    | "failed"
    | "refunded"
    | "partially_refunded";
  fulfillmentStatus: "ready" | "exception";
}>;

const operationNames = (ops: ReturnType<typeof createCartOps>) => ops.map(({ name }) => name);

const order = (id: string, overrides: OrderOverrides = {}) =>
  commitDocument(
    "order",
    id,
    {
      checkoutAttemptId: `checkout-${id}`,
      orderNumber: `TC-${id}`,
      customerEmail: `${id}@example.test`,
      amount: 4600,
      currency: "USD",
      items: [{ variantId: "mug-blue", quantity: 2, unitAmount: 2300 }],
      stripePaymentIntentId: `pi_private_${id}`,
      providerPaymentKey: `provider_private_${id}`,
      providerPaymentIdentity: { account: `acct_private_${id}` },
      status: "processing",
      paymentStatus: "paid",
      fulfillmentStatus: "ready",
      published: false,
      ...overrides,
    },
    { ctx: context },
  );

function staffContext(): CmsOpContext {
  return {
    actor: "api",
    request: new Request("https://store.example.test"),
    access: publicContext(),
    session: {
      isAuthenticated: true,
      isAdmin: true,
      role: "admin",
      user: { id: "staff-1" },
      permissions: ["content.read"],
    },
  };
}

it("registers read-only staff order operations only when host authorization is configured", () => {
  const absent = operationNames(createCartOps("tancommerce", () => null, true));
  const configured = operationNames(
    createCartOps("tancommerce", () => null, true, undefined, {
      orderAdministration: {
        authorize: async () => true,
        listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
      },
    }),
  );

  expect(absent).not.toContain("tancommerceListAdminOrders");
  expect(absent).not.toContain("tancommerceGetAdminOrder");
  expect(configured).toContain("tancommerceListAdminOrders");
  expect(configured).toContain("tancommerceGetAdminOrder");
});

it("lists only host-authorized orders with a redacted overview and validated filters", async () => {
  await order("order-owned");
  await order("order-foreign");
  const authorize = vi.fn(async ({ orderId }: { orderId: string }) => orderId === "order-owned");
  const listAuthorizedOrders = vi.fn(async () => ({
    orderIds: ["order-owned", "order-foreign"],
    nextCursor: "tenant-a:next",
  }));
  const [list] = orderAdministrationOps({ authorize, listAuthorizedOrders });

  const result = await list.run(
    { status: "processing", search: "TC-", cursor: "tenant-a:current", limit: 10 },
    staffContext(),
  );

  expect(listAuthorizedOrders).toHaveBeenCalledWith(
    expect.objectContaining({
      status: "processing",
      search: "TC-",
      cursor: "tenant-a:current",
      limit: 10,
    }),
  );
  expect(result).toEqual({
    items: [
      {
        orderId: "order-owned",
        orderNumber: "TC-order-owned",
        status: "processing",
        paymentStatus: "paid",
        fulfillmentStatus: "ready",
        amount: 4600,
        currency: "USD",
        itemCount: 1,
      },
    ],
    nextCursor: "tenant-a:next",
  });
  expect(JSON.stringify(result)).not.toContain("example.test");
  expect(JSON.stringify(result)).not.toContain("pi_private");
  expect(JSON.stringify(result)).not.toContain("provider_private");
  expect(JSON.stringify(result)).not.toContain("acct_private");
  expect(authorize).toHaveBeenCalledTimes(2);
});

it("reads an order detail only after rechecking host authorization in its storage transaction", async () => {
  await order("order-owned");
  const authorize = vi.fn(async ({ orderId }: { orderId: string }) => orderId === "order-owned");
  const [, get] = orderAdministrationOps({
    authorize,
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
  });

  const result = await get.run({ orderId: "order-owned" }, staffContext());

  expect(result).toEqual({
    orderId: "order-owned",
    orderNumber: "TC-order-owned",
    customerEmail: "order-owned@example.test",
    status: "processing",
    paymentStatus: "paid",
    fulfillmentStatus: "ready",
    amount: 4600,
    currency: "USD",
    itemCount: 1,
    items: [{ variantId: "mug-blue", quantity: 2, unitAmount: 2300 }],
  });
  expect(JSON.stringify(result)).not.toContain("pi_private");
  expect(JSON.stringify(result)).not.toContain("provider_private");
  expect(JSON.stringify(result)).not.toContain("acct_private");
  expect(authorize).toHaveBeenCalledOnce();
});

it("rejects non-staff sessions and hides foreign order existence", async () => {
  await order("order-foreign");
  const authorize = vi.fn(async () => false);
  const [list, get] = orderAdministrationOps({
    authorize,
    listAuthorizedOrders: async () => ({ orderIds: ["order-foreign"], nextCursor: null }),
  });
  const ctx = staffContext();

  for (const denied of [
    { ...ctx, actor: "mcp" as const },
    { ...ctx, request: undefined },
    { ...ctx, session: { ...ctx.session, isAuthenticated: false } },
    { ...ctx, session: { ...ctx.session, permissions: [] } },
    { ...ctx, session: { ...ctx.session, scope: { apiKeyId: "key-1" } } },
    { ...ctx, session: { ...ctx.session, agent: "review-agent" } },
    { ...ctx, session: { ...ctx.session, scope: { collections: ["product"] } } },
  ]) {
    await expect(list.run({}, denied)).rejects.toThrow("access");
    await expect(get.run({ orderId: "order-foreign" }, denied)).rejects.toThrow("access");
  }

  await expect(get.run({ orderId: "order-foreign" }, ctx)).rejects.toThrow("not found");
  expect(await list.run({}, ctx)).toEqual({ items: [], nextCursor: null });
});

it("fails closed on invalid host pages and sanitizes authorization failures", async () => {
  await order("order-hidden");
  const ctx = staffContext();
  const malformed = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({ orderIds: ["one", "one"], nextCursor: null }),
  })[0];
  await expect(malformed.run({}, ctx)).rejects.toThrow("unavailable");

  const rejected = orderAdministrationOps({
    authorize: async () => {
      throw new Error("private grant lookup token");
    },
    listAuthorizedOrders: async () => ({ orderIds: ["order-hidden"], nextCursor: null }),
  })[0];
  await expect(rejected.run({}, ctx)).rejects.toThrow("unavailable");
  await expect(rejected.run({}, ctx)).rejects.not.toThrow("private grant lookup token");
});

it("lists valid zero-total orders without inventing a provider payment", async () => {
  await order("order-free", {
    orderNumber: "TC-FREE",
    amount: 0,
    status: "fulfilled",
    paymentStatus: "no_payment_required",
    items: [{ variantId: "free-sample", quantity: 1, unitAmount: 0 }],
  });
  const [list] = orderAdministrationOps({
    authorize: async ({ orderId }) => orderId === "order-free",
    listAuthorizedOrders: async () => ({ orderIds: ["order-free"], nextCursor: null }),
  });

  await expect(list.run({}, staffContext())).resolves.toEqual({
    items: [
      {
        orderId: "order-free",
        orderNumber: "TC-FREE",
        status: "fulfilled",
        paymentStatus: "no_payment_required",
        fulfillmentStatus: "ready",
        amount: 0,
        currency: "USD",
        itemCount: 1,
      },
    ],
    nextCursor: null,
  });
});
