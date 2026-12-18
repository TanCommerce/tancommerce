import { randomUUID } from "node:crypto";
import { commitDocument, getAs, systemContext } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { checkoutAttemptCollection } from "../src/collections/index.ts";
import {
  admin,
  confirmShopper,
  operation,
  offlineStaffAuthorization,
  otherShopper,
  owner,
  providerInitialize,
  setDestination,
  setItem,
  setShippingMethod,
  zeroShopper,
  writeVariant,
} from "./offline-payment-fixture.ts";

async function saveCodSettings(allowVirtualOrders: boolean, expectedRevision = 0) {
  const result = await operation("tancommerceSaveOfflinePaymentSettings", {
    token: admin,
    method: "POST",
    input: {
      method: "cod",
      settings: {
        expectedRevision,
        enabled: true,
        title: "Cash on delivery",
        description: "Pay the courier in cash",
        instructions: "Pay the full amount at delivery.",
        allowedShippingMethodIds: ["delivery"],
        allowVirtualOrders,
      },
    },
  });
  expect(result.status).toBe(200);
}

async function createDeliveryMethods() {
  await commitDocument("shipping_zone", "rest", {
    name: "Rest of world",
    order: 0,
    locations: [],
    postcodes: [],
    published: false,
  });
  for (const [id, type, order] of [
    ["delivery", "flat", 0],
    ["pickup", "pickup", 1],
  ] as const) {
    await commitDocument("shipping_method", id, {
      name: id === "delivery" ? "Courier delivery" : "Local pickup",
      zone: "rest",
      type,
      taxStatus: "none",
      order,
      ...(type === "flat"
        ? { flatRateAmountMinor: 0, flatRateCurrency: "USD" }
        : { pickupCostMinor: 0 }),
      enabled: true,
      published: false,
    });
  }
}

it("allows physical COD only for configured delivery and records exact cash collection", async () => {
  offlineStaffAuthorization.mockResolvedValue(true);
  await saveCodSettings(false);
  await createDeliveryMethods();
  expect((await setItem(owner, "offline-variant", 1)).status).toBe(200);
  expect((await setDestination(owner)).status).toBe(200);
  expect((await setShippingMethod(owner, "delivery")).status).toBe(200);
  const checkout = await confirmShopper(owner);
  const methods = await operation("tancommerceListOfflinePaymentMethods", {
    token: owner,
    input: { checkoutId: checkout.id },
  });
  expect(await methods.json()).toMatchObject({ result: [{ method: "cod" }] });
  const created = await operation("tancommerceCreateOfflineOrder", {
    token: owner,
    method: "POST",
    input: { checkoutId: checkout.id, method: "cod" },
  });
  expect(created.status).toBe(200);
  expect(
    await getAs(systemContext("inspect physical COD before cash collection"), {
      collection: "order",
      id: checkout.id,
    }),
  ).toMatchObject({
    doc: {
      status: "processing",
      paymentStatus: "unpaid",
      amount: 2500,
    },
  });
  const beforeCollection = await getAs(
    systemContext("verify COD collection does not change stock"),
    {
      collection: "product_variant",
      id: "offline-variant",
    },
  );
  const partialCollection = await operation("tancommerceRecordCodCollection", {
    token: admin,
    method: "POST",
    input: { orderId: checkout.id, requestId: randomUUID(), amount: 2499, currency: "USD" },
  });
  expect(partialCollection.status).toBe(409);
  const wrongCurrencyCollection = await operation("tancommerceRecordCodCollection", {
    token: admin,
    method: "POST",
    input: { orderId: checkout.id, requestId: randomUUID(), amount: 2500, currency: "EUR" },
  });
  expect(wrongCurrencyCollection.status).toBe(409);
  const deniedCollection = await operation("tancommerceRecordCodCollection", {
    token: owner,
    method: "POST",
    input: { orderId: checkout.id, requestId: randomUUID(), amount: 2500, currency: "USD" },
  });
  expect(deniedCollection.status).toBe(403);
  expect(
    await getAs(systemContext("verify invalid COD collections create no receipt"), {
      collection: "offline_payment_receipt",
      id: checkout.id,
    }),
  ).toBeNull();

  const pickupToken = otherShopper;
  expect((await setItem(pickupToken, "offline-variant", 1)).status).toBe(200);
  expect((await setDestination(pickupToken)).status).toBe(200);
  expect((await setShippingMethod(pickupToken, "pickup")).status).toBe(200);
  const pickupCheckout = await confirmShopper(pickupToken);
  const pickupMethods = await operation("tancommerceListOfflinePaymentMethods", {
    token: pickupToken,
    input: { checkoutId: pickupCheckout.id },
  });
  expect(await pickupMethods.json()).toMatchObject({ result: [] });
  const pickupOrder = await operation("tancommerceCreateOfflineOrder", {
    token: pickupToken,
    method: "POST",
    input: { checkoutId: pickupCheckout.id, method: "cod" },
  });
  expect(pickupOrder.status).toBe(409);

  const collected = await operation("tancommerceRecordCodCollection", {
    token: admin,
    method: "POST",
    input: { orderId: checkout.id, requestId: randomUUID(), amount: 2500, currency: "USD" },
  });
  expect(collected.status).toBe(200);
  const collectedBody = await collected.json();
  expect(collectedBody).toMatchObject({
    result: {
      orderId: checkout.id,
      status: "paid",
      outcome: "collected",
      amount: 2500,
      currency: "USD",
    },
  });
  const repeatedCollection = await operation("tancommerceRecordCodCollection", {
    token: admin,
    method: "POST",
    input: { orderId: checkout.id, requestId: randomUUID(), amount: 2500, currency: "USD" },
  });
  expect(await repeatedCollection.json()).toEqual(collectedBody);
  const receipt = await getAs(systemContext("inspect attributed COD collection"), {
    collection: "offline_payment_receipt",
    id: checkout.id,
  });
  expect(receipt?.doc).toMatchObject({
    method: "cod",
    outcome: "collected",
    actorId: "offline-admin",
    amount: 2500,
    currency: "USD",
  });
  const afterCollection = await getAs(
    systemContext("verify COD collection has no second stock effect"),
    {
      collection: "product_variant",
      id: "offline-variant",
    },
  );
  expect(afterCollection?.doc.inventory).toBe(beforeCollection?.doc.inventory);
  expect(providerInitialize).not.toHaveBeenCalled();
});

it("denies virtual-only COD by default and withholds no entitlement before allowed collection", async () => {
  offlineStaffAuthorization.mockResolvedValue(true);
  await saveCodSettings(false);
  await commitDocument("product", "digital-product", {
    title: "Digital delivery",
    productType: "digital",
    published: true,
  });
  await writeVariant("digital-variant", { product: "digital-product", inventory: 5 });
  expect((await setItem(owner, "digital-variant", 1)).status).toBe(200);
  const deniedCheckout = await confirmShopper(owner);
  const deniedChoices = await operation("tancommerceListOfflinePaymentMethods", {
    token: owner,
    input: { checkoutId: deniedCheckout.id },
  });
  expect(await deniedChoices.json()).toMatchObject({ result: [] });

  await saveCodSettings(true, 1);
  expect((await setItem(otherShopper, "digital-variant", 1)).status).toBe(200);
  const allowedCheckout = await confirmShopper(otherShopper);
  const allowedChoices = await operation("tancommerceListOfflinePaymentMethods", {
    token: otherShopper,
    input: { checkoutId: allowedCheckout.id },
  });
  expect(await allowedChoices.json()).toMatchObject({ result: [{ method: "cod" }] });
  const created = await operation("tancommerceCreateOfflineOrder", {
    token: otherShopper,
    method: "POST",
    input: { checkoutId: allowedCheckout.id, method: "cod" },
  });
  expect(created.status).toBe(200);
  expect(
    await getAs(systemContext("inspect virtual COD before collection"), {
      collection: "order",
      id: allowedCheckout.id,
    }),
  ).toMatchObject({ doc: { paymentStatus: "unpaid", status: "processing" } });
  expect(
    await getAs(systemContext("verify placing virtual COD creates no digital entitlement"), {
      collection: "digital_entitlement",
      id: allowedCheckout.id,
    }),
  ).toBeNull();
  const collected = await operation("tancommerceRecordCodCollection", {
    token: admin,
    method: "POST",
    input: {
      orderId: allowedCheckout.id,
      requestId: randomUUID(),
      amount: 2500,
      currency: "USD",
    },
  });
  expect(collected.status).toBe(200);
  expect(
    await getAs(systemContext("verify virtual collection records payment"), {
      collection: "order",
      id: allowedCheckout.id,
    }),
  ).toMatchObject({ doc: { paymentStatus: "paid" } });

  expect((await setItem(zeroShopper, "digital-variant", 1)).status).toBe(200);
  const marketplaceCheckout = await confirmShopper(zeroShopper);
  const attempt = await getAs(systemContext("tag virtual COD as marketplace for exclusion"), {
    collection: checkoutAttemptCollection.name,
    id: marketplaceCheckout.id,
  });
  expect(attempt).not.toBeNull();
  await commitDocument(checkoutAttemptCollection.name, marketplaceCheckout.id, {
    ...attempt!.doc,
    marketplaceEnabled: true,
    published: false,
  });
  const marketplace = await operation("tancommerceCreateOfflineOrder", {
    token: zeroShopper,
    method: "POST",
    input: { checkoutId: marketplaceCheckout.id, method: "cod" },
  });
  expect(marketplace.status).toBe(409);
  expect(
    await getAs(systemContext("verify marketplace COD created no order"), {
      collection: "order",
      id: marketplaceCheckout.id,
    }),
  ).toBeNull();
  expect(providerInitialize).not.toHaveBeenCalled();
});
