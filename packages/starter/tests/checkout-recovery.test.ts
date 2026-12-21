import { createHash } from "node:crypto";
import { commitDocument, getAs, listAudit } from "@tanstack/cms-core/server";
import { createRoutes } from "@tanstack/cms-ui-react/virtual-routes";
import { expect, it } from "vite-plus/test";
import { definition } from "../src/cms.definition.ts";
import { checkoutRoutes } from "../src/checkout-routes.ts";
import { staffCheckoutDefinition } from "../src/staff-checkout.definition.ts";
import { cmsOperation, confirmCart, context, createCart } from "./checkout-host-fixture.ts";

const list = (kind: string, cookie: string) =>
  cmsOperation("tancommerceListCheckoutRecovery", { kind }, cookie);
const confirmationId = `stripe-event-${createHash("sha256")
  .update(JSON.stringify(["stripe", "acct_starter", false, "evt_starter"]))
  .digest("hex")}`;
const payment = (cookie: string) =>
  cmsOperation("tancommerceRetryPaymentConfirmation", { confirmationId }, cookie, "POST");

it("registers staff recovery and exposes both private retry workflows to authorized staff", async () => {
  const routes = createRoutes(definition, { custom: checkoutRoutes });
  expect(JSON.stringify(routes)).toContain("admin.checkout-recovery.tsx");
  expect(JSON.stringify(routes)).toContain("admin.marketplace-recovery.tsx");
  expect(JSON.stringify(routes)).toContain("admin.tax-report.tsx");
  expect(JSON.stringify(routes)).toContain("admin.download-report.tsx");
  expect(JSON.stringify(checkoutRoutes)).not.toContain("admin.marketplace-recovery.tsx");
  expect(JSON.stringify(staffCheckoutDefinition)).toContain("/marketplace-recovery");
  expect(JSON.stringify(staffCheckoutDefinition)).toContain("/tax-report");
  expect(JSON.stringify(staffCheckoutDefinition)).toContain("/download-report");
  expect(JSON.stringify(routes)).toContain("seller.orders.tsx");
  expect(JSON.stringify(routes)).toContain("admin.payment-providers.tsx");
  expect(JSON.stringify(routes)).toContain("api.paystack.webhook.ts");
  expect(JSON.stringify(routes)).toContain("api.flutterwave.webhook.ts");
  expect(JSON.stringify(routes)).toContain("api.private-download-files.ts");
  const checkoutId = await confirmCart(await createCart());
  const attempt = await getAs(context, { collection: "checkout_attempt", id: checkoutId });
  await commitDocument("checkout_attempt", checkoutId, {
    ...attempt?.doc,
    paymentStatus: "paid",
    reservationState: "released",
  });
  await commitDocument("payment_confirmation", confirmationId, {
    stripeEventId: "evt_starter",
    stripeAccountId: "acct_starter",
    livemode: false,
    providerEventIdentity: {
      provider: "stripe",
      account: "acct_starter",
      environment: "test",
      deliveryId: "evt_starter",
    },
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
    result: { items: [{ confirmationId, processingState: "processed" }] },
  });
  expect(await (await list("payment", granted)).json()).toMatchObject({
    result: { items: [{ confirmationId, processingState: "processed" }] },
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
