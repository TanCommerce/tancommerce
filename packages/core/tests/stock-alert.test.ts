import { getStorage, listAs, publicContext, runEventDispatch } from "@tanstack/cms-core/server";
import { afterEach, expect, it } from "vite-plus/test";
import { stockAlertDeliveryCollection, storeSettingsCollection } from "../src/collections/index.ts";
import { setMailAdapter } from "../src/mail.ts";
import type { MailMessage } from "../src/mail.ts";
import { processDueStockAlerts, stockAlertSettingsOps } from "../src/stock-alert.ts";
import {
  STORE_STOCK_ALERT_SETTING_ID,
  STORE_STOCK_ALERT_SETTING_KEY,
} from "../src/stock-alert-schema.ts";
import { op, staff, viewer, writeVariant } from "./checkout-fixture.ts";

const storeId = "tancommerce";

afterEach(() => {
  setMailAdapter(null);
});

async function saveSettings(input: {
  enabled: boolean;
  lowStockThreshold: number;
  recipients: Array<string>;
  expectedRevision: number;
}) {
  return op("tancommerceSaveStockAlertSettings", {
    token: staff,
    method: "POST",
    input,
  });
}

async function alertRecords() {
  return (await getStorage()).queryDocuments({
    collections: [stockAlertDeliveryCollection.name],
    where: [{ field: "storeId", value: storeId, scalar: true }],
    limit: 20,
  });
}

it("saves private merchant settings with authorization, validation and revision checks", async () => {
  const initial = await op("tancommerceGetStockAlertSettings", { token: staff });
  expect(initial.status).toBe(200);
  expect(await initial.json()).toMatchObject({
    result: {
      enabled: false,
      lowStockThreshold: 2,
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
      recipients: ["merchant@example.test"],
    }),
    published: false,
  });
  expect(
    (await listAs(publicContext(), { collection: storeSettingsCollection.name })).items,
  ).toHaveLength(0);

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
  ]) {
    const response = await saveSettings({ ...invalid, expectedRevision: 1 });
    expect(response.ok).toBe(false);
  }

  const getOperation = stockAlertSettingsOps()[0];
  expect(getOperation.name).toBe("tancommerceGetStockAlertSettings");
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
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const result = await processDueStockAlerts(now);
    if (attempt < 9) {
      expect(result.retried).toBe(1);
      const queued = (await alertRecords()).items[0];
      now = Number(queued?.doc.nextAttemptAt) + 1;
    } else {
      expect(result).toMatchObject({ failed: 1, retried: 0 });
    }
  }

  expect(attempts).toBe(10);
  expect((await alertRecords()).items[0]?.doc).toMatchObject({ status: "failed", attempts: 10 });
  expect(await processDueStockAlerts(now + 60 * 60_000)).toMatchObject({ failed: 0, sent: 0 });
  expect(attempts).toBe(10);
});
