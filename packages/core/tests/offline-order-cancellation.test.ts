import { randomUUID } from "node:crypto";
import { commitDocument, getAs, systemContext } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import {
  writeVariant,
  admin,
  confirmShopper,
  operation,
  offlineStaffAuthorization,
  owner,
  setItem,
} from "./offline-payment-fixture.ts";

async function bankOrder(quantity = 1, configure = true) {
  offlineStaffAuthorization.mockResolvedValue(true);
  if (configure) {
    const settings = await operation("tancommerceSaveOfflinePaymentSettings", {
      token: admin,
      method: "POST",
      input: {
        method: "bank_transfer",
        settings: {
          expectedRevision: 0,
          enabled: true,
          title: "Bank transfer",
          description: "Transfer",
          instructions: "Use the order reference.",
          bankAccounts: [{ accountName: "Store", accountNumber: "123", bankName: "Bank" }],
          allowedShippingMethodIds: [],
        },
      },
    });
    expect(settings.status).toBe(200);
  }
  await setItem(owner, "offline-variant", quantity);
  const checkout = await confirmShopper(owner);
  const response = await operation("tancommerceCreateOfflineOrder", {
    token: owner,
    method: "POST",
    input: { checkoutId: checkout.id, method: "bank_transfer" },
  });
  expect(response.status).toBe(200);
  return checkout.id;
}

it("cancels only independently authorized unpaid orders in a bulk request", async () => {
  const first = await bankOrder();
  const second = await bankOrder(2, false);
  const bulk = (token = admin, confirmNoFundsReceived = true, orderIds = [first, second]) =>
    operation("tancommerceBulkCancelUnpaidOfflineOrders", {
      token,
      method: "POST",
      input: { orderIds, confirmNoFundsReceived },
    });
  expect((await bulk(owner)).status).toBe(403);
  expect((await bulk(admin, false)).status).toBe(400);
  expect((await bulk(admin, true, [first, first])).status).toBe(400);
  offlineStaffAuthorization.mockImplementation(
    async ({ session, orderId }) => session.user?.id === "offline-admin" && orderId === first,
  );
  const response = await bulk();
  expect(response.status, await response.clone().text()).toBe(200);
  expect(await response.json()).toMatchObject({
    result: {
      results: [
        { orderId: first, status: "cancelled" },
        { orderId: second, status: "not_found" },
      ],
    },
  });
  expect(await inventory()).toBe(3);
  expect((await getAs(context, { collection: "order", id: second }))?.doc.status).toBe("on-hold");
  offlineStaffAuthorization.mockResolvedValue(true);
  const receipt = await operation("tancommerceRecordOfflineReceipt", {
    token: admin,
    method: "POST",
    input: { orderId: second, requestId: randomUUID(), amount: 5000, currency: "USD" },
  });
  expect(receipt.status).toBe(200);
  const retry = await bulk();
  expect(await retry.json()).toMatchObject({
    result: {
      results: [
        { orderId: first, status: "cancelled" },
        { orderId: second, status: "ineligible" },
      ],
    },
  });
  expect(await inventory()).toBe(3);
}, 60_000);
function cancel(orderId: string, token = admin, confirmNoFundsReceived = true) {
  return operation("tancommerceCancelUnpaidOfflineOrder", {
    token,
    method: "POST",
    input: { orderId, confirmNoFundsReceived },
  });
}
const context = systemContext("inspect offline cancellation inventory");
async function inventory() {
  return (await getAs(context, { collection: "product_variant", id: "offline-variant" }))?.doc
    .inventory;
}

it("authorizes cancellation and restores allocated stock exactly once", async () => {
  const id = await bankOrder();
  expect(await inventory()).toBe(4);
  expect((await cancel(id, owner)).status).toBe(403);
  expect((await cancel(id, admin, false)).status).toBe(400);
  offlineStaffAuthorization.mockResolvedValue(false);
  expect((await cancel(id)).status).toBe(403);
  offlineStaffAuthorization.mockResolvedValue(true);
  const responses = await Promise.all([cancel(id), cancel(id)]);
  expect(
    responses.map((response) => response.status),
    JSON.stringify(await Promise.all(responses.map((response) => response.clone().text()))),
  ).toEqual([200, 200]);
  expect(await inventory()).toBe(5);
  expect((await getAs(context, { collection: "order", id }))?.doc).toMatchObject({
    status: "cancelled",
    paymentStatus: "unpaid",
  });
  expect((await getAs(context, { collection: "checkout_attempt", id }))?.doc).toMatchObject({
    reservationState: "released",
    paymentStatus: "failed",
    releaseReason: "offline_order_cancelled",
  });
  const receipt = await operation("tancommerceRecordOfflineReceipt", {
    token: admin,
    method: "POST",
    input: { orderId: id, requestId: randomUUID(), amount: 2500, currency: "USD" },
  });
  expect(receipt.status).toBe(409);
});

it("does not cancel or restock an order after its receipt is recorded", async () => {
  const id = await bankOrder();
  const receipt = await operation("tancommerceRecordOfflineReceipt", {
    token: admin,
    method: "POST",
    input: { orderId: id, requestId: randomUUID(), amount: 2500, currency: "USD" },
  });
  expect(receipt.status).toBe(200);
  expect((await cancel(id)).status).toBe(409);
  expect(await inventory()).toBe(4);
});

it("restores only the allocated portion of a backordered line", async () => {
  await writeVariant("offline-variant", { inventory: 1, backorders: "allow" });
  const id = await bankOrder(3);
  expect(await inventory()).toBe(0);
  expect((await cancel(id)).status).toBe(200);
  expect(await inventory()).toBe(1);
});

it("prevents cancellation when tracked inventory configuration changed", async () => {
  const id = await bankOrder();
  const variant = await getAs(context, { collection: "product_variant", id: "offline-variant" });
  if (!variant || typeof variant.doc._revision !== "number") {
    throw new Error("Missing variant revision");
  }
  await commitDocument(
    "product_variant",
    "offline-variant",
    { ...variant.doc, trackInventory: false },
    {
      ctx: context,
      expectedRevision: variant.doc._revision,
    },
  );
  expect((await cancel(id)).status).toBe(409);
  expect(await inventory()).toBe(4);
  expect((await getAs(context, { collection: "order", id }))?.doc.status).toBe("on-hold");
});

it("serializes cancellation against receipt recording", async () => {
  const id = await bankOrder();
  const [cancelled, receipt] = await Promise.all([
    cancel(id),
    operation("tancommerceRecordOfflineReceipt", {
      token: admin,
      method: "POST",
      input: { orderId: id, requestId: randomUUID(), amount: 2500, currency: "USD" },
    }),
  ]);
  expect([cancelled.status, receipt.status].sort((left, right) => left - right)).toEqual([
    200, 409,
  ]);
  expect(await inventory()).toBe(cancelled.status === 200 ? 5 : 4);
});
