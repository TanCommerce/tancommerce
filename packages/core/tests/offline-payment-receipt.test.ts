import { randomUUID } from "node:crypto";
import { commitDocument, getAs, systemContext } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import {
  admin,
  confirmShopper,
  deniedStaff,
  operation,
  offlineStaffAuthorization,
  owner,
  otherShopper,
  providerInitialize,
  setItem,
} from "./offline-payment-fixture.ts";

async function saveBankSettings(method: "bank_transfer" | "cheque") {
  const settings = {
    enabled: true,
    title: method === "bank_transfer" ? "Bank transfer" : "Cheque",
    description: "Pay the full amount",
    instructions: "Use the order number as your payment reference.",
    allowedShippingMethodIds: [],
    ...(method === "bank_transfer"
      ? {
          bankAccounts: [
            { accountName: "Store", accountNumber: "receipt-account", bankName: "Fixture Bank" },
          ],
        }
      : null),
  };
  const saved = await operation("tancommerceSaveOfflinePaymentSettings", {
    token: admin,
    method: "POST",
    input: { method, settings: { expectedRevision: 0, ...settings } },
  });
  expect(saved.status).toBe(200);
}

async function createPendingOfflineOrder(shopper: string, method: "bank_transfer" | "cheque") {
  expect((await setItem(shopper, "offline-variant", 1)).status).toBe(200);
  const checkout = await confirmShopper(shopper);
  const order = await operation("tancommerceCreateOfflineOrder", {
    token: shopper,
    method: "POST",
    input: { checkoutId: checkout.id, method },
  });
  expect(order.status).toBe(200);
  return checkout.id;
}

it("records exact bank and cheque receipts once without changing inventory", async () => {
  offlineStaffAuthorization.mockResolvedValue(true);
  const cases = [
    { method: "bank_transfer" as const, shopper: owner },
    { method: "cheque" as const, shopper: otherShopper },
  ];
  for (const { method, shopper } of cases) {
    await saveBankSettings(method);
    const orderId = await createPendingOfflineOrder(shopper, method);
    const before = await getAs(systemContext("inspect stock before offline receipt"), {
      collection: "product_variant",
      id: "offline-variant",
    });
    const requestId = randomUUID();
    const response = await operation("tancommerceRecordOfflineReceipt", {
      token: admin,
      method: "POST",
      input: { orderId, requestId, amount: 2500, currency: "USD" },
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      result: {
        orderId,
        status: "paid",
        outcome: "cleared",
        amount: 2500,
        currency: "USD",
      },
    });
    const receipt = await getAs(systemContext("inspect offline receipt audit record"), {
      collection: "offline_payment_receipt",
      id: orderId,
    });
    expect(receipt?.doc).toMatchObject({
      orderId,
      checkoutAttemptId: orderId,
      method,
      outcome: "cleared",
      amount: 2500,
      currency: "USD",
      actorId: "offline-admin",
      requestId,
    });
    expect(typeof receipt?.doc.recordedAt).toBe("string");
    expect(Number.isNaN(Date.parse(String(receipt?.doc.recordedAt)))).toBe(false);
    expect(
      await getAs(systemContext("verify offline receipt paid the order"), {
        collection: "order",
        id: orderId,
      }),
    ).toMatchObject({
      doc: { paymentStatus: "paid", status: "processing", paidAt: receipt?.doc.recordedAt },
    });
    const status = await operation("tancommerceGetCheckoutStatus", {
      token: shopper,
      input: { checkoutId: orderId },
    });
    expect(await status.json()).toMatchObject({
      result: { paymentStatus: "paid", orderId },
    });
    const ownerOrder = await operation("tancommerceGetOfflinePaymentOrder", {
      token: shopper,
      input: { orderId },
    });
    const ownerOrderBody = await ownerOrder.json();
    expect(ownerOrderBody).toMatchObject({
      result: {
        paymentStatus: "paid",
        receipt: { outcome: "cleared", amount: 2500, currency: "USD" },
      },
    });
    expect(JSON.stringify(ownerOrderBody)).not.toContain("offline-admin");
    const staffOrder = await operation("tancommerceGetOfflinePaymentOrderForStaff", {
      token: admin,
      input: { orderId },
    });
    expect(await staffOrder.json()).toMatchObject({
      result: { receipt: { outcome: "cleared", actorId: "offline-admin" } },
    });
    const [sameKeyRetry, distinctKeyRetry] = await Promise.all([
      operation("tancommerceRecordOfflineReceipt", {
        token: admin,
        method: "POST",
        input: { orderId, requestId, amount: 2500, currency: "USD" },
      }),
      operation("tancommerceRecordOfflineReceipt", {
        token: admin,
        method: "POST",
        input: { orderId, requestId: randomUUID(), amount: 2500, currency: "USD" },
      }),
    ]);
    expect(sameKeyRetry.status).toBe(200);
    expect(distinctKeyRetry.status).toBe(200);
    expect(await sameKeyRetry.json()).toEqual(body);
    expect(await distinctKeyRetry.json()).toEqual(body);
    const after = await getAs(systemContext("verify receipts do not allocate inventory"), {
      collection: "product_variant",
      id: "offline-variant",
    });
    expect(after?.doc.inventory).toBe(before?.doc.inventory);
    expect(providerInitialize).not.toHaveBeenCalled();
  }
});

it("rejects unauthorized, partial, excess, and wrong-currency receipt observations without effects", async () => {
  offlineStaffAuthorization.mockResolvedValue(true);
  await saveBankSettings("bank_transfer");
  const orderId = await createPendingOfflineOrder(owner, "bank_transfer");
  const base = { orderId, requestId: randomUUID(), currency: "USD" };
  for (const amount of [2499, 2501]) {
    const partial = await operation("tancommerceRecordOfflineReceipt", {
      token: admin,
      method: "POST",
      input: { ...base, requestId: randomUUID(), amount },
    });
    expect(partial.status).toBe(409);
  }
  const wrongCurrency = await operation("tancommerceRecordOfflineReceipt", {
    token: admin,
    method: "POST",
    input: { ...base, currency: "EUR", amount: 2500 },
  });
  expect(wrongCurrency.status).toBe(409);
  const shopperAttempt = await operation("tancommerceRecordOfflineReceipt", {
    token: owner,
    method: "POST",
    input: { ...base, amount: 2500 },
  });
  expect(shopperAttempt.status).toBe(403);
  const anonymousAttempt = await operation("tancommerceRecordOfflineReceipt", {
    method: "POST",
    input: { ...base, amount: 2500 },
  });
  expect(anonymousAttempt.status).toBe(403);
  offlineStaffAuthorization.mockResolvedValue(false);
  const denied = await operation("tancommerceRecordOfflineReceipt", {
    token: deniedStaff,
    method: "POST",
    input: { ...base, amount: 2500 },
  });
  expect(denied.status).toBe(403);
  expect(
    await getAs(systemContext("verify invalid receipts did not create a receipt"), {
      collection: "offline_payment_receipt",
      id: orderId,
    }),
  ).toBeNull();
  expect(
    await getAs(systemContext("verify invalid receipts leave order unpaid"), {
      collection: "order",
      id: orderId,
    }),
  ).toMatchObject({ doc: { paymentStatus: "unpaid", status: "on-hold" } });
  expect(providerInitialize).not.toHaveBeenCalled();
});

it("does not reopen a canceled order and reports offline refunds as manual reconciliation", async () => {
  offlineStaffAuthorization.mockResolvedValue(true);
  await saveBankSettings("bank_transfer");
  const orderId = await createPendingOfflineOrder(owner, "bank_transfer");
  const order = await getAs(systemContext("cancel offline order for ineligible receipt test"), {
    collection: "order",
    id: orderId,
  });
  expect(order).not.toBeNull();
  await commitDocument("order", orderId, { ...order!.doc, status: "cancelled", published: false });
  const canceledReceipt = await operation("tancommerceRecordOfflineReceipt", {
    token: admin,
    method: "POST",
    input: { orderId, requestId: randomUUID(), amount: 2500, currency: "USD" },
  });
  expect(canceledReceipt.status).toBe(409);
  expect(
    await getAs(systemContext("verify canceled order has no receipt"), {
      collection: "offline_payment_receipt",
      id: orderId,
    }),
  ).toBeNull();
  const secondOrderId = await createPendingOfflineOrder(otherShopper, "bank_transfer");
  const refundedOrder = await getAs(
    systemContext("mark offline order refunded for receipt eligibility test"),
    { collection: "order", id: secondOrderId },
  );
  expect(refundedOrder).not.toBeNull();
  await commitDocument("order", secondOrderId, {
    ...refundedOrder!.doc,
    status: "refunded",
    paymentStatus: "refunded",
    published: false,
  });
  const refundedReceipt = await operation("tancommerceRecordOfflineReceipt", {
    token: admin,
    method: "POST",
    input: { orderId: secondOrderId, requestId: randomUUID(), amount: 2500, currency: "USD" },
  });
  expect(refundedReceipt.status).toBe(409);
  expect(
    await getAs(systemContext("verify refunded order has no new offline receipt"), {
      collection: "offline_payment_receipt",
      id: secondOrderId,
    }),
  ).toBeNull();
  const refund = await operation("tancommerceRequestOfflineRefund", {
    token: admin,
    method: "POST",
    input: { orderId },
  });
  expect(refund.status).toBe(200);
  expect(await refund.json()).toMatchObject({
    result: { orderId, status: "manual_reconciliation_required" },
  });
  expect(providerInitialize).not.toHaveBeenCalled();
});

it("serializes simultaneous distinct receipt requests to one paid transition", async () => {
  offlineStaffAuthorization.mockResolvedValue(true);
  await saveBankSettings("bank_transfer");
  const orderId = await createPendingOfflineOrder(owner, "bank_transfer");
  const [first, second] = await Promise.all(
    [randomUUID(), randomUUID()].map((requestId) =>
      operation("tancommerceRecordOfflineReceipt", {
        token: admin,
        method: "POST",
        input: { orderId, requestId, amount: 2500, currency: "USD" },
      }),
    ),
  );
  expect(first.status).toBe(200);
  expect(second.status).toBe(200);
  const firstBody = await first.json();
  expect(await second.json()).toEqual(firstBody);
  expect(
    await getAs(systemContext("verify concurrent receipt requests created one record"), {
      collection: "offline_payment_receipt",
      id: orderId,
    }),
  ).toMatchObject({ doc: { orderId, amount: 2500, currency: "USD" } });
  expect(
    await getAs(systemContext("verify concurrent receipt requests paid once"), {
      collection: "order",
      id: orderId,
    }),
  ).toMatchObject({ doc: { paymentStatus: "paid" } });
});

it("fails closed when staff authorization is unavailable and rejects a receipt for the wrong method", async () => {
  offlineStaffAuthorization.mockResolvedValue(true);
  await saveBankSettings("bank_transfer");
  const orderId = await createPendingOfflineOrder(owner, "bank_transfer");
  const wrongMethod = await operation("tancommerceRecordCodCollection", {
    token: admin,
    method: "POST",
    input: { orderId, requestId: randomUUID(), amount: 2500, currency: "USD" },
  });
  expect(wrongMethod.status).toBe(409);
  offlineStaffAuthorization.mockRejectedValue(new Error("host grant service unavailable"));
  const unavailable = await operation("tancommerceRecordOfflineReceipt", {
    token: admin,
    method: "POST",
    input: { orderId, requestId: randomUUID(), amount: 2500, currency: "USD" },
  });
  expect(unavailable.status).toBe(500);
  expect(
    await getAs(systemContext("verify unavailable staff grant created no receipt"), {
      collection: "offline_payment_receipt",
      id: orderId,
    }),
  ).toBeNull();
  expect(
    await getAs(systemContext("verify unavailable staff grant left order unpaid"), {
      collection: "order",
      id: orderId,
    }),
  ).toMatchObject({ doc: { paymentStatus: "unpaid" } });
});
