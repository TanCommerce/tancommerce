import { normalizeSession } from "@tanstack/cms-core";
import { commitDocument, getStorage } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { starterOrderAdministration } from "../src/order-administration.server.ts";
import { context, origin } from "./checkout-host-fixture.ts";

const order = (id: string, orderNumber: string, status: "processing" | "fulfilled") =>
  commitDocument(
    "order",
    id,
    {
      checkoutAttemptId: `checkout-${id}`,
      placedAt: "2026-03-08T05:00:00.000Z",
      orderNumber,
      amount: 4600,
      currency: "USD",
      items: [{ variantId: "mug-blue", quantity: 2, unitAmount: 2300 }],
      status,
      paymentStatus: "paid",
      fulfillmentStatus: "ready",
      published: false,
    },
    { ctx: context },
  );

const staff = normalizeSession({
  id: "admin-staff",
  name: "Store Admin",
  email: "admin@example.test",
  role: "admin",
});

it("filters report orders by their trusted placement time", async () => {
  await order("order-in-range", "TC-200", "processing");
  await commitDocument(
    "order",
    "order-after-range",
    {
      checkoutAttemptId: "checkout-order-after-range",
      placedAt: "2026-03-09T04:00:00.000Z",
      orderNumber: "TC-201",
      amount: 4600,
      currency: "USD",
      items: [{ variantId: "mug-blue", quantity: 2, unitAmount: 2300 }],
      status: "processing",
      paymentStatus: "paid",
      fulfillmentStatus: "ready",
      published: false,
    },
    { ctx: context },
  );
  const result = await starterOrderAdministration.listAuthorizedOrders({
    session: staff,
    request: new Request(origin),
    placedAtFrom: "2026-03-08T05:00:00.000Z",
    placedAtBefore: "2026-03-09T04:00:00.000Z",
    limit: 10,
  });
  expect(result).toEqual({ orderIds: ["order-in-range"], nextCursor: null });
});

it("filters and pages single-store orders using CMS storage queries", async () => {
  await order("order-a", "TC-100", "processing");
  await order("order-b", "TC-101", "processing");
  await order("order-c", "TC-102", "fulfilled");
  const request = new Request(origin);

  const first = await starterOrderAdministration.listAuthorizedOrders({
    session: staff,
    request,
    status: "processing",
    search: "TC-10",
    limit: 1,
  });
  expect(first).toEqual({ orderIds: ["order-a"], nextCursor: "order-a" });

  const second = await starterOrderAdministration.listAuthorizedOrders({
    session: staff,
    request,
    status: "processing",
    search: "TC-10",
    cursor: first.nextCursor ?? undefined,
    limit: 1,
  });
  expect(second).toEqual({ orderIds: ["order-b"], nextCursor: null });
});

it("grants the single-store adapter only to staff with content read permission", async () => {
  await order("order-a", "TC-100", "processing");
  const request = new Request(origin);
  const deniedStaff = normalizeSession({
    isAuthenticated: true,
    isAdmin: false,
    user: { id: "recovery-staff", role: "recovery" },
    role: "recovery",
    permissions: [],
  });
  const storage = await getStorage();

  await expect(
    starterOrderAdministration.listAuthorizedOrders({
      session: deniedStaff,
      request,
      limit: 10,
    }),
  ).resolves.toEqual({ orderIds: [], nextCursor: null });

  await storage.transaction(async (transaction) => {
    await expect(
      starterOrderAdministration.authorize({
        session: staff,
        request,
        transaction,
        orderId: "order-a",
      }),
    ).resolves.toBe(true);
    await expect(
      starterOrderAdministration.authorize({
        session: deniedStaff,
        request,
        transaction,
        orderId: "order-a",
      }),
    ).resolves.toBe(false);
  });
});
