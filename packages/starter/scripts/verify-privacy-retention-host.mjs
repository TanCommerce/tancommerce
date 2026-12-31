import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import {
  closeStore,
  commitDocument,
  getAs,
  getStorage,
  systemContext,
} from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import {
  createTancommerceDefinition,
  tancommerce,
  previewShopperSavedDataClear,
  clearShopperSavedData,
  previewOrderContactRetention,
  redactOrderContactForRetention,
} from "tancommerce";

const directory = await mkdtemp(join(tmpdir(), "tancommerce-privacy-retention-"));
const origin = "https://privacy-retention.example.test";
const ctx = systemContext("seed privacy retention host verification");
function hashSubject(store, owner) {
  return createHash("sha256")
    .update(JSON.stringify([store, owner]))
    .digest("hex");
}
async function savePolicy() {
  return createCmsApiHandler()(
    new Request(origin + "/api/cms/v1/ops/tancommerceSaveOrderRetentionSettings", {
      method: "POST",
      headers: { origin, "content-type": "application/json", cookie: "staff=admin" },
      body: JSON.stringify({
        expectedVersion: "0",
        policy: {
          pending: null,
          failed: null,
          cancelled: null,
          refunded: null,
          fulfilled: { amount: 1, unit: "days" },
          removePersonalDataOnRequest: false,
        },
      }),
    }),
  );
}

try {
  const definition = createTancommerceDefinition({ cart: true });
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir: directory,
    storage: createPgliteStorage,
    auth: {
      getUser: ({ request }) =>
        request.headers.get("cookie") === "staff=admin"
          ? { id: "staff-admin", name: "Test staff", email: "staff@example.test", role: "admin" }
          : null,
    },
    plugins: [
      tancommerce({
        definition,
        resolveCartOwner: (request) => {
          const cookie = request.headers.get("cookie");
          return cookie === "shopper=shopper-a"
            ? "shopper-a"
            : cookie === "shopper=shopper-b"
              ? "shopper-b"
              : null;
        },
        resolveShopperKind: (request) =>
          request.headers.get("cookie")?.startsWith("shopper=") ? "account" : "guest",
        shopperLists: true,
        saveForLater: true,
        nativeShippingAddressBook: true,
      }),
    ],
  });

  const subject = { store: "tancommerce", owner: "shopper-a", requestId: randomUUID() };
  const digest = hashSubject(subject.store, subject.owner);
  const listId = "shopper-lists-" + digest;
  const savedId = "saved-cart-" + digest;
  const bookId = "cart-" + digest;
  const otherId = "shopper-lists-" + hashSubject(subject.store, "shopper-b");
  const list = { id: randomUUID(), name: "Shopper A list", productIds: [] };
  const otherList = { id: randomUUID(), name: "Shopper B list", productIds: [] };
  await commitDocument(
    "shopper_product_lists",
    listId,
    { ownerKey: listId, lists: [list], published: false },
    { ctx },
  );
  await commitDocument(
    "shopper_product_lists",
    otherId,
    { ownerKey: otherId, lists: [otherList], published: false },
    { ctx },
  );
  await commitDocument(
    "saved_cart_items",
    savedId,
    {
      ownerKey: savedId,
      saved: { entries: [{ variantId: "v", productId: "p", quantity: 1 }] },
      published: false,
    },
    { ctx },
  );
  const addressId = randomUUID();
  await commitDocument(
    "shopper_shipping_address_book",
    bookId,
    {
      book: {
        addresses: [
          {
            id: addressId,
            address: {
              firstName: "Test",
              lastName: "Shopper",
              address1: "1 Street",
              city: "Private",
              country: "GB",
            },
          },
        ],
        defaultId: addressId,
      },
      published: false,
    },
    { ctx },
  );
  async function exportFor(cookie) {
    return createCmsApiHandler()(
      new Request(origin + "/api/cms/v1/ops/tancommerceExportMyCommerceDataPage", {
        method: "POST",
        headers: { origin, "content-type": "application/json", ...(cookie ? { cookie } : null) },
        body: JSON.stringify({ limit: 25 }),
      }),
    );
  }
  assert.equal((await exportFor()).status, 401);
  const exported = await exportFor("shopper=shopper-a");
  assert.equal(exported.status, 200);
  const exportedData = (await exported.json()).result;
  assert.deepEqual(exportedData.productLists, [list]);
  assert.equal(exportedData.savedCartItems.length, 1);
  assert.equal(exportedData.addresses.savedShipping.addresses.length, 1);
  const otherExport = (await (await exportFor("shopper=shopper-b")).json()).result;
  assert.deepEqual(otherExport.productLists, [otherList]);
  assert.deepEqual(otherExport.savedCartItems, []);
  assert.equal(otherExport.addresses.savedShipping.addresses.length, 0);
  const authorizeClear = async ({ store, owner }) =>
    store === subject.store && owner === subject.owner;
  await assert.rejects(
    previewShopperSavedDataClear({ ...subject, owner: "shopper-b" }, authorizeClear),
  );
  const clearPreview = await previewShopperSavedDataClear(subject, authorizeClear);
  assert.deepEqual(clearPreview.counts, { lists: 1, savedItems: 1, addresses: 1 });
  await assert.rejects(
    clearShopperSavedData(
      { ...subject, requestId: randomUUID(), previewToken: clearPreview.previewToken },
      authorizeClear,
    ),
  );
  const clearInput = { ...subject, previewToken: clearPreview.previewToken };
  await assert.rejects(clearShopperSavedData(clearInput, async () => false));
  await clearShopperSavedData(clearInput, authorizeClear);
  const storage = await getStorage();
  assert.deepEqual((await storage.getDocument("shopper_product_lists", listId)).doc.lists, []);
  assert.deepEqual((await storage.getDocument("shopper_product_lists", otherId)).doc.lists, [
    otherList,
  ]);
  assert.deepEqual((await storage.getDocument("saved_cart_items", savedId)).doc.saved, {
    entries: [],
  });
  assert.deepEqual((await storage.getDocument("shopper_shipping_address_book", bookId)).doc.book, {
    addresses: [],
    defaultId: null,
  });

  assert.equal((await savePolicy()).status, 200);
  const orderId = "checkout-" + createHash("sha256").update(randomUUID()).digest("hex");
  await commitDocument(
    "checkout_attempt",
    orderId,
    {
      storeId: subject.store,
      cartKey: bookId,
      shopperKind: "account",
      expiresAt: Date.now() + 1000,
      variantIds: [],
      quote: {},
      paymentStatus: "paid",
      reservationState: "consumed",
      customerEmail: "shopper@example.test",
      customerNote: "Private",
      shippingDestination: { country: "GB", city: "London" },
      shippingStreet: { line1: "1 Private Street" },
      billingCountry: "GB",
      published: false,
    },
    { ctx },
  );
  await commitDocument(
    "order",
    orderId,
    {
      checkoutAttemptId: orderId,
      orderNumber: orderId,
      amount: 2300,
      currency: "USD",
      items: [],
      status: "fulfilled",
      paymentStatus: "paid",
      fulfillmentStatus: "ready",
      customerEmail: "shopper@example.test",
      customerNote: "Private",
      stripePaymentIntentId: "pi_preserved",
      published: false,
    },
    { ctx },
  );
  const orderResponse = await exportFor("shopper=shopper-a");
  assert.equal(orderResponse.status, 200, await orderResponse.clone().text());
  const orderExport = (await orderResponse.json()).result;
  assert.equal(orderExport.orders.length, 1);
  assert.equal(orderExport.orders[0].customerEmail, "shopper@example.test");
  const otherOrderExport = (await (await exportFor("shopper=shopper-b")).json()).result;
  assert.deepEqual(otherOrderExport.orders, []);
  const orderSubject = { store: subject.store, orderId, requestId: randomUUID() };
  const statusChangedAt = Date.now() - 3 * 86_400_000;
  const authorizeOrder = async ({ store }) => ({
    authorized: store === subject.store,
    onHold: false,
    statusChangedAt,
  });
  await assert.rejects(
    previewOrderContactRetention({ ...orderSubject, store: "other" }, authorizeOrder),
  );
  const preview = await previewOrderContactRetention(orderSubject, authorizeOrder);
  const input = { ...orderSubject, previewToken: preview.previewToken };
  await assert.rejects(
    redactOrderContactForRetention(input, async () => ({
      authorized: true,
      onHold: true,
      statusChangedAt,
    })),
  );
  const before = await getAs(ctx, { collection: "order", id: orderId });
  await commitDocument(
    "order",
    orderId,
    { ...before.doc, customerNote: "Changed" },
    { ctx, expectedRevision: Number(before.doc._revision), expectedPendingVersion: 0 },
  );
  await assert.rejects(redactOrderContactForRetention(input, authorizeOrder));
  const fresh = await previewOrderContactRetention(orderSubject, authorizeOrder);
  await redactOrderContactForRetention(
    { ...orderSubject, previewToken: fresh.previewToken },
    authorizeOrder,
  );
  const order = await getAs(ctx, { collection: "order", id: orderId });
  const attempt = await getAs(ctx, { collection: "checkout_attempt", id: orderId });
  assert.equal(order.doc.customerEmail, "");
  assert.equal(order.doc.stripePaymentIntentId, "pi_preserved");
  assert.equal(order.doc.amount, 2300);
  assert.equal(attempt.doc.customerEmail, "");
  assert.deepEqual(attempt.doc.shippingDestination, {});
  assert.equal(attempt.doc.reservationState, "consumed");
  process.stdout.write("Privacy retention host verification passed.\n");
} finally {
  await closeStore();
  await rm(directory, { recursive: true, force: true });
}
