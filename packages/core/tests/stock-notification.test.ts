import { createHash } from "node:crypto";
import type { CmsOpContext } from "@tanstack/cms-core";
import {
  commitDocument,
  getStorage,
  listAs,
  publicContext,
  runEventDispatch,
} from "@tanstack/cms-core/server";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { productStockNotificationCollection } from "../src/collections/index.ts";
import { setMailAdapter } from "../src/mail.ts";
import type { MailMessage } from "../src/mail.ts";
import {
  actOnProductStockNotification,
  processDueProductStockNotifications,
  requestProductStockNotification,
} from "../src/stock-notification.ts";
import { productStockNotificationOps } from "../src/stock-notification-ops.ts";
import { origin, writeVariant } from "./checkout-fixture.ts";

const storeId = "tancommerce";
const options = {
  urlForToken: (token: string, _store: string, action: "confirm" | "unsubscribe") =>
    `https://store.example.test/stock-notifications?action=${action}#${token}`,
  admit: vi.fn(async () => true),
};

afterEach(() => {
  setMailAdapter(null);
  options.admit.mockReset().mockResolvedValue(true);
});

async function records(variantId: string) {
  return (await getStorage()).queryDocuments({
    collections: [productStockNotificationCollection.name],
    where: [
      { field: "storeId", value: storeId, scalar: true },
      { field: "variantId", value: variantId, scalar: true },
    ],
    limit: 10,
  });
}

it("notifies a shared-stock variation when its product is restocked", async () => {
  const sent: Array<MailMessage> = [];
  setMailAdapter({
    send: async (message) => {
      sent.push(message);
      return { id: `mail-${sent.length}` };
    },
  });
  const product = {
    title: "Shared",
    productType: "variable",
    published: true,
    sharedStockEnabled: true,
    sharedStockQuantity: 0,
  };
  await commitDocument("product", "shared", product);
  await commitDocument("product_variant", "shared-red", {
    product: "shared",
    sku: "RED",
    currency: "USD",
    priceCents: 100,
    inventory: 99,
    trackInventory: true,
    stockSource: "product",
    published: true,
    isActive: true,
  });
  expect(
    await requestProductStockNotification(
      storeId,
      "shared-red",
      "shopper@example.test",
      new Request(origin),
      options,
      1000,
    ),
  ).toEqual({ status: "accepted" });
  const pending = (await records("shared-red")).items[0];
  if (!pending) {
    throw new Error("Missing notification.");
  }
  expect(
    (await processDueProductStockNotifications(storeId, options, { now: 2000 })).confirmed,
  ).toBe(1);
  expect(
    await actOnProductStockNotification(storeId, String(pending.doc.token), "confirm", 3000),
  ).toEqual({ status: "confirmed" });
  await commitDocument("product", "shared", { ...product, sharedStockQuantity: 2 });
  await runEventDispatch();
  expect((await records("shared-red")).items[0]?.doc.status).toBe("queued");
  expect(
    (await processDueProductStockNotifications(storeId, options, { now: Date.now() + 1000 })).sent,
  ).toBe(1);
  expect(sent.at(-1)?.to).toBe("shopper@example.test");
}, 45_000);

it("double-confirms privately, notifies once after an out-to-in stock transition, and unsubscribes", async () => {
  const sent: Array<MailMessage> = [];
  setMailAdapter({
    send: async (message) => {
      sent.push(message);
      return { id: `mail-${sent.length}` };
    },
  });
  await writeVariant("sand", { inventory: 0 });

  expect(
    await requestProductStockNotification(
      storeId,
      "sand",
      "SHOPPER@example.test",
      new Request(origin),
      options,
      1000,
    ),
  ).toEqual({ status: "accepted" });
  expect(
    await requestProductStockNotification(
      storeId,
      "sand",
      "shopper@example.test",
      new Request(origin),
      options,
      1001,
    ),
  ).toEqual({ status: "accepted" });
  expect((await records("sand")).items).toHaveLength(1);
  expect(
    (await listAs(publicContext(), { collection: productStockNotificationCollection.name })).items,
  ).toHaveLength(0);
  expect(
    (await processDueProductStockNotifications(storeId, options, { now: 2000 })).confirmed,
  ).toBe(1);
  expect(sent).toHaveLength(1);
  expect(sent[0]?.subject).toBe("Confirm your stock notification");

  await writeVariant("sand", { inventory: 3 });
  await runEventDispatch();
  expect((await records("sand")).items[0]?.doc.status).toBe("confirmation_sent");
  const pending = (await records("sand")).items[0];
  if (!pending) {
    throw new Error("Expected a private notification record.");
  }
  const token = String(pending.doc.token);
  expect(await actOnProductStockNotification("another-store", token, "confirm", 4000)).toEqual({
    status: "unavailable",
  });
  expect(await actOnProductStockNotification(storeId, token, "confirm", 4000)).toEqual({
    status: "confirmed",
  });
  expect((await processDueProductStockNotifications(storeId, options, { now: 5000 })).sent).toBe(1);
  expect(sent).toHaveLength(2);
  expect(sent[1]?.to).toBe("shopper@example.test");
  expect(sent[1]?.idempotencyKey).toBe(`tancommerce-stock-restock-${pending.id}`);

  await runEventDispatch();
  expect((await processDueProductStockNotifications(storeId, options, { now: 7000 })).sent).toBe(0);
  expect(sent).toHaveLength(2);
  expect(await actOnProductStockNotification(storeId, token, "unsubscribe", 8000)).toEqual({
    status: "unsubscribed",
  });
  expect((await records("sand")).items[0]?.doc.status).toBe("unsubscribed");
});

it("does not send before confirmation and retries a failed message with the same provider key", async () => {
  const sent: Array<MailMessage> = [];
  setMailAdapter({
    send: async (message) => {
      sent.push(message);
      if (message.subject.includes("back in stock")) {
        throw new Error("temporary mail failure");
      }
      return {};
    },
  });
  await writeVariant("sand", { inventory: 0 });
  await requestProductStockNotification(
    storeId,
    "sand",
    "guest@example.test",
    new Request(origin),
    options,
    1000,
  );
  const row = (await records("sand")).items[0];
  if (!row) {
    throw new Error("Expected a private notification record.");
  }
  const token = String(row.doc.token);
  await writeVariant("sand", { inventory: 1 });
  await runEventDispatch();
  expect(await processDueProductStockNotifications(storeId, options, { now: 3000 })).toMatchObject({
    sent: 0,
    confirmed: 1,
  });
  expect((await records("sand")).items[0]?.doc.status).toBe("confirmation_sent");
  expect(await actOnProductStockNotification(storeId, token, "confirm", 4000)).toEqual({
    status: "confirmed",
  });
  const failed = await processDueProductStockNotifications(storeId, options, { now: 6000 });
  expect(failed.retried).toBe(1);
  expect((await records("sand")).items[0]?.doc.status).toBe("queued");
  const retryAt = Number((await records("sand")).items[0]?.doc.nextAttemptAt);
  await processDueProductStockNotifications(storeId, options, { now: retryAt + 1 });
  const restockMessages = sent.filter((message) => message.subject.includes("back in stock"));
  expect(restockMessages).toHaveLength(2);
  expect(restockMessages[0]?.idempotencyKey).toBe(restockMessages[1]?.idempotencyKey);
});

it("rejects unavailable and invalid email requests without exposing other subscriber data", async () => {
  const sent: Array<MailMessage> = [];
  setMailAdapter({
    send: async (message) => {
      sent.push(message);
      return {};
    },
  });
  await expect(
    requestProductStockNotification(storeId, "sand", "invalid", new Request(origin), options, 1000),
  ).rejects.toThrow();
  await writeVariant("sand", { inventory: 2 });
  expect(
    await requestProductStockNotification(
      storeId,
      "sand",
      "guest@example.test",
      new Request(origin),
      options,
      2000,
    ),
  ).toEqual({ status: "unavailable" });
  expect(sent).toHaveLength(0);
  expect(options.admit).toHaveBeenCalledWith(
    expect.objectContaining({
      variantId: "sand",
      emailDigest: createHash("sha256").update("guest@example.test").digest("hex"),
    }),
  );
});

it("does not send a confirmation when it cannot provide a secure unsubscribe link", async () => {
  const sent: Array<MailMessage> = [];
  setMailAdapter({
    send: async (message) => {
      sent.push(message);
      return {};
    },
  });
  await writeVariant("sand", { inventory: 0 });
  await requestProductStockNotification(
    storeId,
    "sand",
    "guest@example.test",
    new Request(origin),
    options,
    1000,
  );
  const result = await processDueProductStockNotifications(
    storeId,
    {
      ...options,
      urlForToken: (token, _store, action) =>
        action === "unsubscribe"
          ? "http://insecure.example.test/stock-notifications"
          : `https://store.example.test/stock-notifications?action=${action}#${token}`,
    },
    { now: 2000 },
  );
  expect(result).toMatchObject({ confirmed: 0, retried: 1 });
  expect(sent).toHaveLength(0);
  expect((await records("sand")).items[0]?.doc.status).toBe("pending_confirmation");
});

it("rejects agent and API-key requests and reports manually dispatched events as unsupported", async () => {
  const requestOperation = productStockNotificationOps(storeId, options)[0];
  const baseContext: CmsOpContext = {
    actor: "api",
    request: new Request(origin),
    access: publicContext(),
    session: {
      isAuthenticated: true,
      isAdmin: true,
      role: "admin",
      user: { id: "admin" },
      permissions: [],
    },
  };
  const input = { variantId: "sand", email: "guest@example.test" };
  await expect(
    requestOperation.run(input, {
      ...baseContext,
      session: { ...baseContext.session, agent: "cms-agent" },
    }),
  ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  await expect(
    requestOperation.run(input, {
      ...baseContext,
      session: { ...baseContext.session, scope: { apiKeyId: "key" } },
    }),
  ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  await expect(requestOperation.run(input, baseContext)).rejects.toMatchObject({
    code: "NOT_CONFIGURED",
  });
});
