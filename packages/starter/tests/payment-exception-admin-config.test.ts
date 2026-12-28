import { commitDocument, getStorage } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { recordPaidStockException } from "../../core/src/payment-exception.ts";
import { cmsOperation, context } from "./checkout-host-fixture.ts";
import { z } from "zod";

it("lists the recorded exception and restricts acknowledgement to publishing staff", async () => {
  const checkoutId = "checkout-" + "d".repeat(64);
  await commitDocument(
    "order",
    checkoutId,
    {
      checkoutAttemptId: checkoutId,
      placedAt: "2026-12-20T10:00:00.000Z",
      orderNumber: "TC-EXCEPTION-1",
      amount: 2300,
      currency: "USD",
      items: [{ variantId: "sand", quantity: 1, unitAmount: 2300 }],
      status: "processing",
      paymentStatus: "paid",
      fulfillmentStatus: "exception",
      published: false,
    },
    { ctx: context },
  );
  const storage = await getStorage();
  await storage.transaction((transaction) =>
    recordPaidStockException(transaction, { orderId: checkoutId, provider: "stripe" }),
  );

  const listed = await cmsOperation(
    "tancommerceListPaymentExceptions",
    { limit: 25 },
    "test-staff=viewer",
  );
  const listedBody: unknown = await listed.json();
  expect(listed.status).toBe(200);
  expect(listedBody).toMatchObject({
    result: {
      items: [
        {
          orderId: checkoutId,
          provider: "stripe",
          kind: "paid_stock_unavailable",
          status: "open",
          notification: "not_configured",
        },
      ],
      nextCursor: null,
    },
  });
  expect(JSON.stringify(listedBody)).not.toContain("deliveries");

  const recentOrders = await cmsOperation(
    "tancommerceListAdminOrders",
    { limit: 25, sort: "recent" },
    "test-staff=viewer",
  );
  expect(recentOrders.status).toBe(200);
  expect(await recentOrders.json()).toMatchObject({ result: { items: [], nextCursor: null } });

  const denied = await cmsOperation(
    "tancommerceAcknowledgePaymentException",
    { orderId: checkoutId },
    "test-staff=viewer",
    "POST",
  );
  expect(denied.status).toBe(404);

  const acknowledged = await cmsOperation(
    "tancommerceAcknowledgePaymentException",
    { orderId: checkoutId },
    "test-staff=admin",
    "POST",
  );
  const acknowledgedBody = z
    .object({
      result: z.object({
        status: z.literal("open"),
        acknowledgement: z.object({ actor: z.string(), at: z.number() }),
      }),
    })
    .parse(await acknowledged.json());
  expect(acknowledged.status).toBe(200);
  expect(acknowledgedBody.result.acknowledgement.actor).toBe("admin");
});
