import { randomUUID } from "node:crypto";
import {
  commitDocument,
  getStorage,
  listAs,
  publicContext,
  runEventDispatch,
} from "@tanstack/cms-core/server";
import { afterEach, expect, it } from "vite-plus/test";
import { z } from "zod";
import { customerBackorderDeliveryCollection, orderCollection } from "../src/collections/index.ts";
import {
  processDueCustomerBackorderEmails,
  queueCustomerBackorderEmail,
} from "../src/customer-backorder-email.ts";
import { setMailAdapter } from "../src/mail.ts";
import type { MailMessage } from "../src/mail.ts";
import {
  confirm,
  getQuoteVersion,
  confirmShopper,
  op,
  owner,
  staff,
  setAdjustments,
  setItem,
  writeVariant,
} from "./checkout-fixture.ts";

const storeId = "tancommerce";

function deferredSignal() {
  let resolvePromise: (() => void) | undefined;
  const promise = new Promise<void>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: () => resolvePromise?.() };
}

afterEach(() => {
  setMailAdapter(null);
});

async function createZeroTotalOrder(input: {
  backorders: "no" | "notify" | "allow";
  inventory: number;
  email?: string;
  trackInventory?: boolean;
  stockStatus?: "in_stock" | "out_of_stock" | "on_backorder";
}) {
  await writeVariant("sand", {
    inventory: input.inventory,
    backorders: input.backorders,
    ...(input.trackInventory === undefined ? null : { trackInventory: input.trackInventory }),
    ...(input.stockStatus ? { stockStatus: input.stockStatus } : null),
  });
  setAdjustments({ shipping: 0, discount: 2300, tax: 0 });
  await setItem(owner, "sand", 1);
  const response = await confirm(owner, await getQuoteVersion(owner), randomUUID(), input.email);
  expect(response.status, await response.clone().text()).toBe(200);
  const result = z.object({ result: z.object({ id: z.string() }) }).parse(await response.json());
  return result.result.id;
}

async function deliveryRecords() {
  return (await getStorage()).queryDocuments({
    collections: [customerBackorderDeliveryCollection.name],
    where: [{ field: "storeId", value: storeId, scalar: true }],
    limit: 20,
  });
}

it("queues one private shopper notice for a persisted notify backorder and sends it once", async () => {
  const sent: Array<MailMessage> = [];
  setMailAdapter({
    send: async (message) => {
      if (message.subject.startsWith("Backorder")) {
        sent.push(message);
      }
      return { id: `mail-${sent.length}` };
    },
  });
  const settings = await op("tancommerceSaveMailIdentitySettings", {
    token: staff,
    method: "POST",
    input: {
      identity: { name: "", from: "", replyTo: "" },
      templates: {
        customerOrderConfirmation: { subject: "", additionalContent: "" },
        customerOrderCompleted: { subject: "", additionalContent: "" },
        customerOrderNote: { subject: "", additionalContent: "" },
        customerOrderRefund: { subject: "", additionalContent: "" },
        customerBackorder: {
          subject: "Backorder for {order_number}",
          additionalContent: "No dispatch date is available yet.",
        },
      },
      expectedVersion: "0",
    },
  });
  expect(settings.status, await settings.clone().text()).toBe(200);
  const orderId = await createZeroTotalOrder({
    backorders: "notify",
    inventory: 0,
    email: " SHOPPER@example.test ",
  });
  const storage = await getStorage();
  const order = await storage.getDocument(orderCollection.name, orderId);
  expect(order?.doc).toMatchObject({
    paymentStatus: "no_payment_required",
    items: [{ variantId: "sand", quantity: 1, backorderedQuantity: 1 }],
  });

  await runEventDispatch();
  const rows = (await deliveryRecords()).items;
  expect(rows).toHaveLength(1);
  expect(rows[0]?.doc).toMatchObject({
    storeId,
    orderId,
    orderNumber: orderId,
    recipientEmail: "shopper@example.test",
    items: [{ productName: "Mug", quantity: 1 }],
    status: "queued",
    attempts: 0,
    published: false,
  });
  expect(
    (await listAs(publicContext(), { collection: customerBackorderDeliveryCollection.name })).items,
  ).toHaveLength(0);
  expect(
    await queueCustomerBackorderEmail(storeId, {
      documentId: orderId,
      payload: order?.doc ?? {},
    }),
  ).toEqual({ queued: false });

  expect(await processDueCustomerBackorderEmails(Date.now() + 1)).toMatchObject({ sent: 1 });
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    to: "shopper@example.test",
    subject: `Backorder for ${orderId}`,
    text: expect.stringContaining("No dispatch date is available yet."),
    idempotencyKey: expect.stringMatching(/^tancommerce-customer-backorder-/),
  });
  expect(sent[0]?.text).toContain("1 × Mug");
  expect((await deliveryRecords()).items[0]?.doc.status).toBe("sent");
  expect(await processDueCustomerBackorderEmails(Date.now() + 60_001)).toMatchObject({ sent: 0 });
  expect(sent).toHaveLength(1);
  expect((await storage.getDocument(orderCollection.name, orderId))?.doc.paymentStatus).toBe(
    "no_payment_required",
  );
});

it("marks a queued backorder notice disabled without sending it", async () => {
  const sent: Array<MailMessage> = [];
  setMailAdapter({
    async send(message) {
      if (message.subject.startsWith("Backorder")) {
        sent.push(message);
      }
      return {};
    },
  });
  await createZeroTotalOrder({ backorders: "notify", inventory: 0, email: "buyer@example.test" });
  await runEventDispatch();
  const settings = await op("tancommerceSaveMailIdentitySettings", {
    token: staff,
    method: "POST",
    input: {
      identity: { name: "", from: "", replyTo: "" },
      notifications: {
        customerOrderConfirmation: true,
        customerOrderCompleted: true,
        customerOrderNote: true,
        customerOrderRefund: true,
        customerBackorder: false,
      },
      expectedVersion: "0",
    },
  });
  expect(settings.status, await settings.clone().text()).toBe(200);
  setMailAdapter(null);
  expect(await processDueCustomerBackorderEmails(Date.now() + 1)).toMatchObject({ disabled: 1 });
  expect(sent).toEqual([]);
  expect((await deliveryRecords()).items[0]?.doc).toMatchObject({ status: "disabled" });
  setMailAdapter({
    async send(message) {
      sent.push(message);
      return {};
    },
  });
  expect(await processDueCustomerBackorderEmails(Date.now() + 60_001)).toMatchObject({ sent: 0 });
  expect(sent).toEqual([]);
});

it("uses the email bound to a verified hosted-provider checkout", async () => {
  const sent: Array<MailMessage> = [];
  setMailAdapter({
    send: async (message) => {
      if (message.subject.startsWith("Backorder update for order ")) {
        sent.push(message);
      }
      return {};
    },
  });
  await writeVariant("sand", { inventory: 0, backorders: "notify" });
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const input = { checkoutId: checkout.id, customerEmail: "provider-buyer@example.test" };
  const started = await op("tancommerceStartProviderCheckout", {
    token: owner,
    method: "POST",
    input,
  });
  expect(started.status, await started.clone().text()).toBe(200);
  const settled = await op("tancommerceReconcileProviderCheckout", {
    token: owner,
    method: "POST",
    input: { checkoutId: checkout.id },
  });
  expect(settled.status, await settled.clone().text()).toBe(200);
  const order = await (await getStorage()).getDocument(orderCollection.name, checkout.id);
  expect(order?.doc).toMatchObject({
    customerEmail: "provider-buyer@example.test",
    paymentStatus: "paid",
    items: [{ variantId: "sand", quantity: 1, backorderedQuantity: 1 }],
  });

  await runEventDispatch();
  expect((await deliveryRecords()).items).toHaveLength(1);
  expect(await processDueCustomerBackorderEmails(Date.now() + 1)).toMatchObject({ sent: 1 });
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ to: "provider-buyer@example.test" });
});

it("does not email allow backorders, untracked on-backorder stock, or orders without an email", async () => {
  const sent: Array<MailMessage> = [];
  setMailAdapter({
    send: async (message) => {
      if (message.subject.startsWith("Backorder update for order ")) {
        sent.push(message);
      }
      return {};
    },
  });

  await createZeroTotalOrder({ backorders: "allow", inventory: 0, email: "buyer@example.test" });
  await runEventDispatch();
  expect((await deliveryRecords()).items).toHaveLength(0);

  await createZeroTotalOrder({
    backorders: "no",
    inventory: 0,
    trackInventory: false,
    stockStatus: "on_backorder",
    email: "buyer@example.test",
  });
  await runEventDispatch();
  expect((await deliveryRecords()).items).toHaveLength(0);

  await createZeroTotalOrder({ backorders: "notify", inventory: 0 });
  await runEventDispatch();
  expect((await deliveryRecords()).items).toHaveLength(0);
  expect(sent).toHaveLength(0);
});

it("rejects order lines that disagree with the consumed checkout reservation", async () => {
  const orderId = await createZeroTotalOrder({
    backorders: "no",
    inventory: 1,
    email: "buyer@example.test",
  });
  const storage = await getStorage();
  const order = await storage.getDocument(orderCollection.name, orderId);
  if (!order) {
    throw new Error("The test order was not saved.");
  }
  await commitDocument(orderCollection.name, orderId, {
    ...order.doc,
    items: [{ variantId: "sand", quantity: 1, backorderedQuantity: 1 }],
  });
  expect(
    await queueCustomerBackorderEmail(storeId, {
      documentId: orderId,
      payload: order.doc,
    }),
  ).toEqual({ queued: false });
  expect((await deliveryRecords()).items).toHaveLength(0);
});

it("keeps queued notices private without mail and retries failures with a stable key", async () => {
  const orderId = await createZeroTotalOrder({
    backorders: "notify",
    inventory: 0,
    email: "buyer@example.test",
  });
  await runEventDispatch();
  expect(await processDueCustomerBackorderEmails(Date.now() + 1)).toMatchObject({
    sent: 0,
    unsupported: true,
  });
  expect((await deliveryRecords()).items[0]?.doc.status).toBe("queued");

  const sent: Array<MailMessage> = [];
  let shouldFail = true;
  setMailAdapter({
    send: async (message) => {
      if (!message.subject.startsWith("Backorder update for order ")) {
        return {};
      }
      sent.push(message);
      if (shouldFail) {
        throw new Error("temporary mail adapter failure");
      }
      return {};
    },
  });
  expect(await processDueCustomerBackorderEmails(Date.now() + 2)).toMatchObject({ retried: 1 });
  const queued = (await deliveryRecords()).items[0];
  expect(queued?.doc).toMatchObject({ status: "queued", attempts: 1 });
  shouldFail = false;
  expect(
    await processDueCustomerBackorderEmails(Number(queued?.doc.nextAttemptAt) + 1),
  ).toMatchObject({ sent: 1 });
  expect(sent).toHaveLength(2);
  expect(sent[0]?.idempotencyKey).toBe(sent[1]?.idempotencyKey);
  expect((await deliveryRecords()).items[0]?.doc.status).toBe("sent");
  expect(await (await getStorage()).getDocument(orderCollection.name, orderId)).toMatchObject({
    doc: { paymentStatus: "no_payment_required" },
  });
});

it("claims a due customer message once when delivery workers run concurrently", async () => {
  const orderId = await createZeroTotalOrder({
    backorders: "notify",
    inventory: 0,
    email: "buyer@example.test",
  });
  await runEventDispatch();
  const sent: Array<MailMessage> = [];
  const started = deferredSignal();
  const blocked = deferredSignal();
  setMailAdapter({
    send: async (message) => {
      if (!message.subject.startsWith("Backorder update for order ")) {
        return {};
      }
      sent.push(message);
      started.resolve();
      await blocked.promise;
      return {};
    },
  });
  const now = Date.now() + 1;
  const first = processDueCustomerBackorderEmails(now);
  await started.promise;
  const second = await processDueCustomerBackorderEmails(now);
  blocked.resolve();
  expect(await first).toMatchObject({ sent: 1 });
  expect(second).toMatchObject({ sent: 0, skipped: 0 });
  expect(sent).toHaveLength(1);
  expect((await deliveryRecords()).items).toMatchObject([{ doc: { orderId, status: "sent" } }]);
});

it("marks a delivery failed after ten rejected adapter attempts", async () => {
  let attempts = 0;
  setMailAdapter({
    send: async (message) => {
      if (!message.subject.startsWith("Backorder update for order ")) {
        return {};
      }
      attempts += 1;
      throw new Error("mail provider unavailable");
    },
  });
  await createZeroTotalOrder({
    backorders: "notify",
    inventory: 0,
    email: "buyer@example.test",
  });
  await runEventDispatch();

  let now = Date.now() + 1;
  const deliveryResults = [];
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const result = await processDueCustomerBackorderEmails(now);
    deliveryResults.push(result);
    if (attempt < 9) {
      const queued = (await deliveryRecords()).items[0];
      now = Number(queued?.doc.nextAttemptAt) + 1;
    }
  }
  expect(deliveryResults).toHaveLength(10);
  expect(deliveryResults.slice(0, 9).map(({ retried }) => retried)).toEqual(Array(9).fill(1));
  expect(deliveryResults.at(-1)).toMatchObject({ failed: 1, retried: 0 });
  expect(attempts).toBe(10);
  expect((await deliveryRecords()).items[0]?.doc).toMatchObject({
    status: "failed",
    attempts: 10,
  });
});
