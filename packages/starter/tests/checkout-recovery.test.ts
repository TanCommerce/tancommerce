import { commitDocument, getAs, listAudit } from "@tanstack/cms-core/server";
import { createRoutes } from "@tanstack/cms-ui-react/virtual-routes";
import { expect, it } from "vite-plus/test";
import { definition } from "../src/cms.definition.ts";
import { checkoutRoutes } from "../src/checkout-routes.ts";
import { cmsOperation, confirmCart, context, createCart } from "./checkout-host-fixture.ts";

const list = (kind: string, cookie: string) =>
  cmsOperation("tancommerceListCheckoutRecovery", { kind }, cookie);
const payment = (cookie: string) =>
  cmsOperation(
    "tancommerceRetryPaymentConfirmation",
    { confirmationId: "payment" },
    cookie,
    "POST",
  );

it("registers staff recovery and exposes both private retry workflows to authorized staff", async () => {
  const routes = createRoutes(definition, { custom: checkoutRoutes });
  expect(JSON.stringify(routes)).toContain("admin.checkout-recovery.tsx");
  const checkoutId = await confirmCart(await createCart());
  const attempt = await getAs(context, { collection: "checkout_attempt", id: checkoutId });
  await commitDocument("checkout_attempt", checkoutId, {
    ...attempt?.doc,
    paymentStatus: "paid",
    reservationState: "released",
  });
  await commitDocument("payment_confirmation", "payment", {
    stripeEventId: "evt_starter",
    stripeAccountId: "acct_starter",
    checkoutAttemptId: checkoutId,
    stripeSessionId: "cs_test_starter",
    stripePaymentIntentId: "pi_starter",
    processingState: "processed",
    outcome: "paid",
    published: false,
  });
  await commitDocument("order", checkoutId, {
    checkoutAttemptId: checkoutId,
    orderNumber: checkoutId,
    customerEmail: "private@example.test",
    stripePaymentIntentId: "pi_starter",
    items: [{ variantId: "sand", quantity: 1, unitAmount: 2300 }],
    amount: 2300,
    currency: "USD",
    paymentStatus: "paid",
    fulfillmentStatus: "exception",
    status: "paid",
    published: false,
  });
  const admin = "test-staff=admin";
  const editor = "test-staff=editor";
  const granted = "test-staff=granted";
  const fulfillment = (cookie: string) =>
    cmsOperation("tancommerceRetryFulfillment", { orderId: checkoutId }, cookie, "POST");
  expect((await list("payment", editor)).status).toBe(403);
  expect((await list("fulfillment", editor)).status).toBe(403);
  expect((await payment(editor)).status).toBe(403);
  expect((await fulfillment(editor)).status).toBe(403);
  expect((await list("payment", "")).status).toBe(401);
  expect((await list("payment", await createCart())).status).toBe(403);
  expect(await (await list("payment", admin)).json()).toMatchObject({
    result: { items: [{ confirmationId: "payment", processingState: "processed" }] },
  });
  expect(await (await list("payment", granted)).json()).toMatchObject({
    result: { items: [{ confirmationId: "payment", processingState: "processed" }] },
  });
  expect(
    (await cmsOperation("listDocumentSummaries", { collection: "product" }, granted, "POST"))
      .status,
  ).toBeGreaterThanOrEqual(400);
  const projected = await (await list("fulfillment", admin)).json();
  expect(projected).toEqual({
    result: {
      nextCursor: null,
      items: [
        {
          orderId: checkoutId,
          checkoutId,
          amount: 2300,
          currency: "USD",
          stripePaymentIntentId: "pi_starter",
          paymentStatus: "paid",
          fulfillmentStatus: "exception",
        },
      ],
    },
  });
  expect(await (await payment(admin)).json()).toMatchObject({
    result: { processingState: "processed" },
  });
  expect(await (await payment(granted)).json()).toMatchObject({
    result: { processingState: "processed" },
  });
  expect(await (await fulfillment(granted)).json()).toMatchObject({
    result: { fulfillmentStatus: "ready" },
  });
  expect(await listAudit()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ actor: "admin", action: "tancommerce.retry-payment.processed" }),
      expect.objectContaining({ actor: "granted", action: "tancommerce.retry-fulfillment.ready" }),
    ]),
  );
});
