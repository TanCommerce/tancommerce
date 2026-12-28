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
import { readCatalog } from "../src/catalog.ts";
import {
  checkoutAttemptCollection,
  orderCollection,
  stockAlertDeliveryCollection,
  storeSettingsCollection,
} from "../src/collections/index.ts";
import { setMailAdapter } from "../src/mail.ts";
import type { MailMessage } from "../src/mail.ts";
import { loadStoreStockAlertSettings } from "../src/stock-alert-settings.ts";
import {
  processDueStockAlerts,
  queueBackorderStockAlerts,
  stockAlertSettingsOps,
} from "../src/stock-alert.ts";
import { readReservation } from "../src/checkout-store.ts";
import {
  parseStockAlertSettingsJson,
  STORE_STOCK_ALERT_SETTING_ID,
  STORE_STOCK_ALERT_SETTING_KEY,
} from "../src/stock-alert-schema.ts";
import {
  confirm,
  getQuoteVersion,
  op,
  owner,
  setItem,
  confirmShopper,
  setAdjustments,
  staff,
  viewer,
  writeVariant,
} from "./checkout-fixture.ts";

const storeId = "tancommerce";

afterEach(() => {
  setMailAdapter(null);
});

async function saveSettings(input: {
  enabled: boolean;
  lowStockThreshold: number;
  noStockEnabled?: boolean;
  outOfStockThreshold?: number;
  backorderEnabled?: boolean;
  recipients: Array<string>;
  expectedRevision: number;
}) {
  return op("tancommerceSaveStockAlertSettings", {
    token: staff,
    method: "POST",
    input: { noStockEnabled: false, outOfStockThreshold: 0, ...input },
  });
}

async function alertRecords() {
  return (await getStorage()).queryDocuments({
    collections: [stockAlertDeliveryCollection.name],
    where: [{ field: "storeId", value: storeId, scalar: true }],
    limit: 20,
  });
}

it("queues one merchant alert for a shared product stock threshold", async () => {
  expect(
    (
      await saveSettings({
        enabled: true,
        lowStockThreshold: 2,
        noStockEnabled: true,
        recipients: ["merchant@example.test"],
        expectedRevision: 0,
      })
    ).status,
  ).toBe(200);
  const product = {
    title: "Shared",
    productType: "variable",
    published: true,
    sharedStockEnabled: true,
    sharedStockQuantity: 5,
  };
  await commitDocument("product", "shared", product);
  await commitDocument("product", "shared", { ...product, sharedStockQuantity: 1 });
  await runEventDispatch();
  const records = await alertRecords();
  expect(records.items).toHaveLength(1);
  expect(records.items[0]?.doc).toMatchObject({
    stockProductId: "shared",
    kind: "low_stock",
    inventory: 1,
  });
}, 45_000);

async function confirmZeroTotalBackorder() {
  const response = await confirm(owner, await getQuoteVersion(owner), randomUUID());
  expect(response.status).toBe(200);
  return z
    .object({ result: z.object({ id: z.string(), status: z.literal("completed") }) })
    .parse(await response.json()).result.id;
}

it("saves private merchant settings with authorization, validation and revision checks", async () => {
  const initial = await op("tancommerceGetStockAlertSettings", { token: staff });
  expect(initial.status).toBe(200);
  expect(await initial.json()).toMatchObject({
    result: {
      enabled: false,
      lowStockThreshold: 2,
      noStockEnabled: false,
      outOfStockThreshold: 0,
      backorderEnabled: true,
      recipients: [],
      revision: 0,
      mailConfigured: false,
    },
  });

  const saved = await saveSettings({
    enabled: true,
    lowStockThreshold: 4,
    recipients: [" MERCHANT@example.test "],
    expectedRevision: 0,
  });
  expect(saved.status, await saved.clone().text()).toBe(200);
  expect(await saved.json()).toMatchObject({
    result: {
      enabled: true,
      lowStockThreshold: 4,
      noStockEnabled: false,
      outOfStockThreshold: 0,
      backorderEnabled: true,
      recipients: ["merchant@example.test"],
      revision: 1,
    },
  });
  const record = await (
    await getStorage()
  ).getDocument(storeSettingsCollection.name, STORE_STOCK_ALERT_SETTING_ID);
  expect(record?.doc).toMatchObject({
    key: STORE_STOCK_ALERT_SETTING_KEY,
    valueJson: JSON.stringify({
      enabled: true,
      lowStockThreshold: 4,
      noStockEnabled: false,
      outOfStockThreshold: 0,
      backorderEnabled: true,
      recipients: ["merchant@example.test"],
    }),
    published: false,
  });
  expect(
    (await listAs(publicContext(), { collection: storeSettingsCollection.name })).items,
  ).toHaveLength(0);
  expect(
    parseStockAlertSettingsJson(
      JSON.stringify({
        enabled: true,
        lowStockThreshold: 4,
        recipients: ["merchant@example.test"],
      }),
    ),
  ).toMatchObject({
    noStockEnabled: false,
    outOfStockThreshold: 0,
    backorderEnabled: true,
  });

  expect((await op("tancommerceGetStockAlertSettings")).status).toBe(403);
  expect((await op("tancommerceGetStockAlertSettings", { token: viewer })).status).toBe(403);
  expect(
    (
      await saveSettings({
        enabled: false,
        lowStockThreshold: 4,
        recipients: ["merchant@example.test"],
        expectedRevision: 0,
      })
    ).status,
  ).toBe(409);

  for (const invalid of [
    { enabled: true, lowStockThreshold: 0, recipients: ["merchant@example.test"] },
    { enabled: true, lowStockThreshold: 4, recipients: ["invalid"] },
    {
      enabled: true,
      lowStockThreshold: 4,
      recipients: ["merchant@example.test", "MERCHANT@example.test"],
    },
    {
      enabled: false,
      lowStockThreshold: 4,
      noStockEnabled: true,
      outOfStockThreshold: -1,
      recipients: ["merchant@example.test"],
    },
  ]) {
    const response = await saveSettings({ ...invalid, expectedRevision: 1 });
    expect(response.ok).toBe(false);
  }

  const getOperation = stockAlertSettingsOps()[0];
  expect(getOperation.name).toBe("tancommerceGetStockAlertSettings");
});

it("queues private merchant email retries for notify and allow backorders from a real order", async () => {
  const sent: Array<MailMessage> = [];
  let shouldFail = true;
  setMailAdapter({
    send: async (message) => {
      if (message.subject.startsWith("Order confirmation for ")) {
        return { id: "order-confirmation" };
      }
      sent.push(message);
      if (shouldFail) {
        throw new Error("temporary mail adapter failure");
      }
      return { id: `mail-${sent.length}` };
    },
  });
  await saveSettings({
    enabled: false,
    lowStockThreshold: 2,
    backorderEnabled: true,
    recipients: ["merchant@example.test"],
    expectedRevision: 0,
  });
  await writeVariant("sand", { inventory: 1, backorders: "notify" });
  await writeVariant("slate", { inventory: 0, backorders: "allow" });
  setAdjustments({ shipping: 0, discount: 9200, tax: 0 });
  await setItem(owner, "sand", 3);
  await setItem(owner, "slate", 1);
  const orderId = await confirmZeroTotalBackorder();
  const storage = await getStorage();
  const order = await storage.getDocument(orderCollection.name, orderId);
  if (!order) {
    throw new Error("Zero-total checkout order was not saved.");
  }
  expect(order.doc).toMatchObject({
    checkoutAttemptId: orderId,
    paymentStatus: "no_payment_required",
    items: [
      { variantId: "sand", quantity: 3, backorderedQuantity: 2 },
      { variantId: "slate", quantity: 1, backorderedQuantity: 1 },
    ],
  });
  await runEventDispatch();
  const event = { documentId: orderId, payload: order.doc };
  expect((await alertRecords()).items).toHaveLength(2);
  expect(await queueBackorderStockAlerts(storeId, event)).toEqual({ queued: 0 });
  const queued = (await alertRecords()).items.map(({ doc }) => doc);
  expect(queued).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        storeId,
        orderId,
        variantId: "sand",
        productName: "Mug",
        kind: "backorder",
        backorderedQuantity: 2,
        recipients: ["merchant@example.test"],
        status: "queued",
        published: false,
      }),
      expect.objectContaining({
        storeId,
        orderId,
        variantId: "slate",
        productName: "Mug",
        kind: "backorder",
        backorderedQuantity: 1,
        recipients: ["merchant@example.test"],
        status: "queued",
        published: false,
      }),
    ]),
  );
  expect(
    (await listAs(publicContext(), { collection: stockAlertDeliveryCollection.name })).items,
  ).toHaveLength(0);

  expect(await processDueStockAlerts(Date.now() + 1)).toMatchObject({ retried: 2 });
  const retryRows = (await alertRecords()).items;
  expect(retryRows.every(({ doc }) => doc.status === "queued")).toBe(true);
  shouldFail = false;
  const retryAt = Math.max(...retryRows.map(({ doc }) => Number(doc.nextAttemptAt)));
  expect(await processDueStockAlerts(retryAt + 1)).toMatchObject({ sent: 2 });
  expect(sent).toHaveLength(4);
  expect(sent.slice(0, 2).map(({ idempotencyKey }) => idempotencyKey)).toEqual(
    sent.slice(2).map(({ idempotencyKey }) => idempotencyKey),
  );
  expect(sent.slice(2)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        to: ["merchant@example.test"],
        subject: "Backorder: Mug",
        text: expect.stringContaining(`Order ${orderId} has 2 backordered item(s)`),
        idempotencyKey: expect.stringMatching(/^tancommerce-stock-alert-/),
      }),
      expect.objectContaining({
        to: ["merchant@example.test"],
        subject: "Backorder: Mug",
        text: expect.stringContaining(`Order ${orderId} has 1 backordered item(s)`),
        idempotencyKey: expect.stringMatching(/^tancommerce-stock-alert-/),
      }),
    ]),
  );
  expect((await alertRecords()).items.every(({ doc }) => doc.status === "sent")).toBe(true);
});

it("does not queue merchant backorder email when the setting is disabled", async () => {
  await saveSettings({
    enabled: false,
    lowStockThreshold: 2,
    backorderEnabled: false,
    recipients: ["merchant@example.test"],
    expectedRevision: 0,
  });
  await writeVariant("sand", { inventory: 1, backorders: "notify" });
  setAdjustments({ shipping: 0, discount: 6900, tax: 0 });
  await setItem(owner, "sand", 3);
  const orderId = await confirmZeroTotalBackorder();

  await runEventDispatch();
  expect((await alertRecords()).items).toHaveLength(0);
  expect(await queueBackorderStockAlerts(storeId, { documentId: orderId, payload: {} })).toEqual({
    queued: 0,
  });
});

it("ignores persisted order backorders that the consumed checkout does not permit", async () => {
  await saveSettings({
    enabled: false,
    lowStockThreshold: 2,
    backorderEnabled: true,
    recipients: ["merchant@example.test"],
    expectedRevision: 0,
  });
  await writeVariant("sand", { inventory: 5, backorders: "no" });
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const storage = await getStorage();
  const attempt = await storage.getDocument(checkoutAttemptCollection.name, checkout.id);
  expect(attempt).not.toBeNull();
  expect(readReservation(attempt?.doc).stockReservations).toContainEqual(
    expect.objectContaining({ variantId: "sand", backorders: "no" }),
  );
  await commitDocument(checkoutAttemptCollection.name, checkout.id, {
    ...attempt?.doc,
    reservationState: "consumed",
    paymentStatus: "paid",
    published: false,
  });
  await commitDocument(orderCollection.name, checkout.id, {
    orderNumber: "TC-FORGED-BACKORDER",
    checkoutAttemptId: checkout.id,
    amount: 2500,
    currency: "USD",
    items: [{ variantId: "sand", quantity: 1, backorderedQuantity: 1 }],
    fulfillmentStatus: "ready",
    status: "paid",
    paymentStatus: "paid",
    published: false,
  });

  await runEventDispatch();
  expect((await alertRecords()).items).toHaveLength(0);
});

it("queues a private low-stock alert once per crossing and suppresses out-of-stock transitions", async () => {
  const sent: Array<MailMessage> = [];
  setMailAdapter({
    send: async (message) => {
      sent.push(message);
      return { id: `mail-${sent.length}` };
    },
  });
  await saveSettings({
    enabled: true,
    lowStockThreshold: 2,
    recipients: ["merchant@example.test"],
    expectedRevision: 0,
  });

  await writeVariant("sand", { inventory: 2 });
  await runEventDispatch();
  expect((await alertRecords()).items).toHaveLength(1);
  expect((await alertRecords()).items[0]?.doc).toMatchObject({
    storeId,
    variantId: "sand",
    productName: "Mug",
    inventory: 2,
    threshold: 2,
    recipients: ["merchant@example.test"],
    status: "queued",
    published: false,
  });
  expect(
    (await listAs(publicContext(), { collection: stockAlertDeliveryCollection.name })).items,
  ).toHaveLength(0);

  const now = Date.now() + 1;
  const concurrent = await Promise.all([processDueStockAlerts(now), processDueStockAlerts(now)]);
  expect(concurrent.reduce((sentCount, result) => sentCount + result.sent, 0)).toBe(1);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    to: ["merchant@example.test"],
    subject: "Low stock: Mug",
    text: expect.stringContaining("has 2 item(s) remaining"),
    idempotencyKey: expect.stringMatching(/^tancommerce-stock-alert-/),
  });
  await runEventDispatch();
  expect(await processDueStockAlerts(now + 60_000)).toMatchObject({ sent: 0 });
  expect(sent).toHaveLength(1);

  await writeVariant("sand", { inventory: 1 });
  await runEventDispatch();
  expect((await alertRecords()).items).toHaveLength(1);
  await writeVariant("sand", { inventory: 0 });
  await runEventDispatch();
  expect((await alertRecords()).items).toHaveLength(1);
  await writeVariant("sand", { inventory: 4 });
  await runEventDispatch();
  await writeVariant("sand", { inventory: 1 });
  await runEventDispatch();
  expect((await alertRecords()).items).toHaveLength(2);
});

it("keeps alerts queued without a mail adapter and retries failures with the same provider key", async () => {
  await saveSettings({
    enabled: true,
    lowStockThreshold: 2,
    recipients: ["merchant@example.test"],
    expectedRevision: 0,
  });
  await writeVariant("sand", { inventory: 2 });
  await runEventDispatch();
  expect(await processDueStockAlerts(Date.now() + 1)).toMatchObject({
    sent: 0,
    unsupported: true,
  });
  expect((await alertRecords()).items[0]?.doc.status).toBe("queued");

  const sent: Array<MailMessage> = [];
  let shouldFail = true;
  setMailAdapter({
    send: async (message) => {
      if (message.subject.startsWith("Order confirmation for ")) {
        return { id: "order-confirmation" };
      }
      sent.push(message);
      if (shouldFail) {
        throw new Error("temporary mail adapter failure");
      }
      return {};
    },
  });
  const failed = await processDueStockAlerts(Date.now() + 2);
  expect(failed.retried).toBe(1);
  const queued = (await alertRecords()).items[0];
  expect(queued?.doc.status).toBe("queued");
  const retryAt = Number(queued?.doc.nextAttemptAt);
  shouldFail = false;
  const retried = await processDueStockAlerts(retryAt + 1);
  expect(retried.sent).toBe(1);
  expect(sent).toHaveLength(2);
  expect(sent[0]?.idempotencyKey).toBe(sent[1]?.idempotencyKey);
  expect((await alertRecords()).items[0]?.doc.status).toBe("sent");
});

it("queues separate no-stock and low-stock notices at their configured thresholds", async () => {
  const sent: Array<MailMessage> = [];
  setMailAdapter({
    send: async (message) => {
      if (message.subject.startsWith("Order confirmation for ")) {
        return { id: "order-confirmation" };
      }
      sent.push(message);
      return { id: `mail-${sent.length}` };
    },
  });
  await writeVariant("thresholded");
  await saveSettings({
    enabled: true,
    lowStockThreshold: 3,
    noStockEnabled: true,
    outOfStockThreshold: 2,
    recipients: ["merchant@example.test"],
    expectedRevision: 0,
  });

  await writeVariant("thresholded", { inventory: 2 });
  await runEventDispatch();
  expect((await alertRecords()).items).toHaveLength(1);
  expect((await alertRecords()).items[0]?.doc).toMatchObject({
    kind: "no_stock",
    inventory: 2,
    threshold: 2,
  });

  const now = Date.now() + 1;
  expect(await processDueStockAlerts(now)).toMatchObject({ sent: 1 });
  expect(sent[0]).toMatchObject({
    subject: "Out-of-stock threshold reached: Mug",
    text: expect.stringContaining("configured out-of-stock threshold of 2"),
  });

  await writeVariant("thresholded", { inventory: 1 });
  await runEventDispatch();
  expect((await alertRecords()).items).toHaveLength(1);

  await writeVariant("thresholded", { inventory: 5 });
  await runEventDispatch();
  await writeVariant("thresholded", { inventory: 3 });
  await runEventDispatch();
  const alerts = (await alertRecords()).items;
  expect(alerts).toHaveLength(2);
  expect(alerts.map((record) => record.doc)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: "low_stock", inventory: 3, threshold: 3 }),
      expect.objectContaining({ kind: "no_stock", inventory: 2, threshold: 2 }),
    ]),
  );
  expect(await processDueStockAlerts(Date.now() + 1)).toMatchObject({ sent: 1 });
  expect(sent[1]).toMatchObject({ subject: "Low stock: Mug" });
});

it("uses variant and product low-stock amounts before the store-wide threshold", async () => {
  await saveSettings({
    enabled: true,
    lowStockThreshold: 2,
    noStockEnabled: false,
    outOfStockThreshold: 0,
    recipients: ["merchant@example.test"],
    expectedRevision: 0,
  });
  await commitDocument("product", "mug", {
    title: "Mug",
    published: true,
    lowStockAmountOverride: { enabled: true, amount: 5 },
  });
  const storage = await getStorage();
  expect((await storage.getDocument("product", "mug"))?.doc.lowStockAmountOverride).toMatchObject({
    enabled: true,
    amount: 5,
  });
  expect(
    (await storage.getDocument("product_variant", "sand"))?.doc.lowStockAmountOverrideEnabled,
  ).toBe(false);

  await writeVariant("sand", { inventory: 6 });
  await runEventDispatch();
  expect((await alertRecords()).items).toHaveLength(0);
  await writeVariant("sand", { inventory: 5 });
  await runEventDispatch();

  await writeVariant("slate", {
    inventory: 3,
    lowStockAmountOverrideEnabled: true,
    lowStockAmount: 3,
  });
  await runEventDispatch();

  const thresholds = (await alertRecords()).items
    .map((record) => record.doc.threshold)
    .sort((left, right) => Number(left) - Number(right));
  expect(thresholds).toEqual([3, 5]);

  await commitDocument("product", "mug", {
    title: "Mug",
    lowStockAmountOverride: { enabled: true, amount: 0 },
  });
  await writeVariant("sand", { inventory: 2 });
  await runEventDispatch();
  expect((await alertRecords()).items).toHaveLength(2);

  const publicProducts = JSON.stringify(await listAs(publicContext(), { collection: "product" }));
  expect(publicProducts).not.toContain("lowStockAmount");
  expect(publicProducts).not.toContain("lowStockAmountOverrideEnabled");
});

it("rejects invalid product and variant low-stock amounts through CMS validation", async () => {
  await expect(
    commitDocument("product", "invalid-low-stock-product", {
      title: "Invalid threshold product",
      lowStockAmountOverride: { enabled: true, amount: -1 },
    }),
  ).rejects.toThrow();
  await expect(
    writeVariant("invalid-low-stock-variant", {
      lowStockAmountOverrideEnabled: true,
      lowStockAmount: 1.5,
    }),
  ).rejects.toThrow();
});

it("supports the zero out-of-stock threshold while keeping notices opt-in", async () => {
  await saveSettings({
    enabled: false,
    lowStockThreshold: 2,
    noStockEnabled: true,
    recipients: ["merchant@example.test"],
    expectedRevision: 0,
  });

  await writeVariant("sand", { inventory: 0 });
  await runEventDispatch();
  expect((await alertRecords()).items).toMatchObject([
    { doc: { kind: "no_stock", inventory: 0, threshold: 0 } },
  ]);
});

it("applies the private out-of-stock threshold to catalog, cart, and fresh checkout quotes", async () => {
  await saveSettings({
    enabled: false,
    lowStockThreshold: 2,
    noStockEnabled: false,
    outOfStockThreshold: 2,
    recipients: [],
    expectedRevision: 0,
  });

  await writeVariant("sand", { inventory: 2 });
  const unavailableCatalog = await readCatalog();
  expect(
    unavailableCatalog
      .flatMap((product) => product.variants)
      .find((variant) => variant.id === "sand"),
  ).toMatchObject({ inStock: false });
  expect(JSON.stringify(unavailableCatalog)).not.toContain("outOfStockThreshold");
  expect((await setItem(owner, "sand", 1)).status).toBe(409);

  await writeVariant("sand", { inventory: 3 });
  expect(
    (await readCatalog())
      .flatMap((product) => product.variants)
      .find((variant) => variant.id === "sand"),
  ).toMatchObject({ inStock: true });
  expect((await setItem(owner, "sand", 2)).status).toBe(200);
  expect((await confirm(owner, await getQuoteVersion(owner), randomUUID())).status).toBe(200);

  await saveSettings({
    enabled: false,
    lowStockThreshold: 2,
    noStockEnabled: false,
    outOfStockThreshold: 3,
    recipients: [],
    expectedRevision: 1,
  });
  expect((await op("tancommerceGetCheckoutQuote", { token: owner })).status).toBe(409);

  await writeVariant("sand", { inventory: 0, trackInventory: false, stockStatus: "in_stock" });
  expect(
    (await readCatalog())
      .flatMap((product) => product.variants)
      .find((variant) => variant.id === "sand"),
  ).toMatchObject({ inStock: true });
  expect((await setItem(owner, "sand", 10)).status).toBe(200);
});

it("requires settings locks before reading stock availability inside checkout transactions", async () => {
  let reads = 0;
  await expect(
    loadStoreStockAlertSettings({
      getDocument: async () => {
        reads += 1;
        return null;
      },
    }),
  ).rejects.toMatchObject({ code: "NOT_CONFIGURED" });
  expect(reads).toBe(0);
});

it("marks an alert failed after ten rejected adapter attempts", async () => {
  let attempts = 0;
  setMailAdapter({
    send: async () => {
      attempts += 1;
      throw new Error("mail provider unavailable");
    },
  });
  await saveSettings({
    enabled: true,
    lowStockThreshold: 2,
    recipients: ["merchant@example.test"],
    expectedRevision: 0,
  });
  await writeVariant("sand", { inventory: 2 });
  await runEventDispatch();

  let now = Date.now() + 1;
  const alertResults = [];
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const result = await processDueStockAlerts(now);
    alertResults.push(result);
    if (attempt < 9) {
      const queued = (await alertRecords()).items[0];
      now = Number(queued?.doc.nextAttemptAt) + 1;
    }
  }

  expect(alertResults).toHaveLength(10);
  expect(alertResults.slice(0, 9).map(({ retried }) => retried)).toEqual(Array(9).fill(1));
  expect(alertResults.at(-1)).toMatchObject({ failed: 1, retried: 0 });
  expect(attempts).toBe(10);
  expect((await alertRecords()).items[0]?.doc).toMatchObject({ status: "failed", attempts: 10 });
  expect(await processDueStockAlerts(now + 60 * 60_000)).toMatchObject({ failed: 0, sent: 0 });
  expect(attempts).toBe(10);
});
