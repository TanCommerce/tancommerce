import { commitDocument, getAs, runEventDispatch, systemContext } from "@tanstack/cms-core/server";
import { afterEach, expect, it } from "vite-plus/test";
import { checkoutAttemptCollection } from "../src/collections/index.ts";
import { processDueCustomerBackorderEmails } from "../src/customer-backorder-email.ts";
import { setMailAdapter } from "../src/mail.ts";
import type { MailMessage } from "../src/mail.ts";
import {
  admin,
  confirmShopper,
  deniedStaff,
  operation,
  offlineStaffAuthorization,
  owner,
  otherShopper,
  providerInitialize,
  setDestination,
  setItem,
  setShippingMethod,
  writeVariant,
  zeroShopper,
} from "./offline-payment-fixture.ts";

afterEach(() => {
  setMailAdapter(null);
});

async function saveSettings(
  method: "bank_transfer" | "cheque" | "cod",
  settings: object,
  expectedRevision = 0,
) {
  const response = await operation("tancommerceSaveOfflinePaymentSettings", {
    token: admin,
    method: "POST",
    input: { method, settings: { expectedRevision, ...settings } },
  });
  expect(response.status).toBe(200);
  return response;
}

async function createShippingMethods() {
  await commitDocument("shipping_zone", "rest", {
    name: "Rest of world",
    order: 0,
    locations: [],
    postcodes: [],
    published: false,
  });
  await commitDocument("shipping_method", "delivery", {
    name: "Courier delivery",
    zone: "rest",
    type: "flat",
    taxStatus: "none",
    order: 0,
    flatRateAmountMinor: 0,
    flatRateCurrency: "USD",
    enabled: true,
    published: false,
  });
  await commitDocument("shipping_method", "pickup", {
    name: "Local pickup",
    zone: "rest",
    type: "pickup",
    taxStatus: "none",
    order: 1,
    pickupCostMinor: 0,
    enabled: true,
    published: false,
  });
}

it("lists only eligible enabled offline methods without exposing private bank details", async () => {
  offlineStaffAuthorization.mockResolvedValue(true);
  await saveSettings("bank_transfer", {
    enabled: true,
    title: "Bank transfer",
    description: "Transfer the full amount",
    instructions: "Use the order number as your reference.",
    bankAccounts: [
      { accountName: "Store", accountNumber: "private-account-42", bankName: "Fixture Bank" },
    ],
    allowedShippingMethodIds: ["delivery"],
  });
  await saveSettings("cheque", {
    enabled: true,
    title: "Cheque",
    description: "Pay by cheque",
    instructions: "Send the cheque to the merchant.",
    allowedShippingMethodIds: [],
  });
  await saveSettings("cod", {
    enabled: true,
    title: "Cash on delivery",
    description: "Pay when your order arrives",
    instructions: "Pay the courier in cash.",
    allowedShippingMethodIds: ["delivery"],
    allowVirtualOrders: false,
  });
  await createShippingMethods();

  expect((await setItem(owner, "offline-variant", 1)).status).toBe(200);
  expect((await setDestination(owner)).status).toBe(200);
  expect((await setShippingMethod(owner, "delivery")).status).toBe(200);
  const checkout = await confirmShopper(owner);
  const eligible = await operation("tancommerceListOfflinePaymentMethods", {
    token: owner,
    input: { checkoutId: checkout.id },
  });
  expect(eligible.status).toBe(200);
  const eligibleBody = await eligible.json();
  expect(eligibleBody).toMatchObject({
    result: [
      { method: "bank_transfer", title: "Bank transfer", description: "Transfer the full amount" },
      { method: "cheque", title: "Cheque", description: "Pay by cheque" },
      { method: "cod", title: "Cash on delivery", description: "Pay when your order arrives" },
    ],
  });
  expect(JSON.stringify(eligibleBody)).not.toContain("private-account-42");

  expect((await setItem(otherShopper, "offline-variant", 1)).status).toBe(200);
  expect((await setDestination(otherShopper)).status).toBe(200);
  expect((await setShippingMethod(otherShopper, "pickup")).status).toBe(200);
  const pickupCheckout = await confirmShopper(otherShopper);
  const pickupMethods = await operation("tancommerceListOfflinePaymentMethods", {
    token: otherShopper,
    input: { checkoutId: pickupCheckout.id },
  });
  expect(await pickupMethods.json()).toMatchObject({ result: [{ method: "cheque" }] });

  await saveSettings(
    "cheque",
    {
      enabled: false,
      title: "Cheque",
      description: "Pay by cheque",
      instructions: "Send the cheque to the merchant.",
      allowedShippingMethodIds: [],
    },
    1,
  );
  const disabledMethod = await operation("tancommerceListOfflinePaymentMethods", {
    token: owner,
    input: { checkoutId: checkout.id },
  });
  expect(await disabledMethod.json()).toMatchObject({
    result: [{ method: "bank_transfer" }, { method: "cod" }],
  });

  const attempt = await getAs(
    systemContext("mark offline method fixture checkout as marketplace"),
    {
      collection: checkoutAttemptCollection.name,
      id: checkout.id,
    },
  );
  expect(attempt).not.toBeNull();
  await commitDocument(checkoutAttemptCollection.name, checkout.id, {
    ...attempt!.doc,
    marketplaceEnabled: true,
    published: false,
  });
  const marketplaceMethods = await operation("tancommerceListOfflinePaymentMethods", {
    token: owner,
    input: { checkoutId: checkout.id },
  });
  expect(await marketplaceMethods.json()).toMatchObject({ result: [] });

  expect(providerInitialize).not.toHaveBeenCalled();
});

it("omits offline choices for a zero-total checkout", async () => {
  offlineStaffAuthorization.mockResolvedValue(true);
  await saveSettings("cheque", {
    enabled: true,
    title: "Cheque",
    description: "Pay by cheque",
    instructions: "Send the cheque to the merchant.",
    allowedShippingMethodIds: [],
  });
  await commitDocument("product", "zero-product", {
    title: "Free digital product",
    productType: "digital",
    published: true,
  });
  await writeVariant("zero-variant", {
    product: "zero-product",
    priceCents: 0,
    inventory: 5,
  });
  expect((await setItem(zeroShopper, "zero-variant", 1)).status).toBe(200);
  const checkout = await confirmShopper(zeroShopper);
  expect(checkout.status).toBe("completed");
  const methods = await operation("tancommerceListOfflinePaymentMethods", {
    token: zeroShopper,
    input: { checkoutId: checkout.id },
  });
  expect(methods.status).toBe(200);
  expect(await methods.json()).toMatchObject({ result: [] });
  expect(providerInitialize).not.toHaveBeenCalled();
});

it("creates one unpaid bank-transfer order from the confirmed server quote", async () => {
  offlineStaffAuthorization.mockResolvedValue(true);
  await saveSettings("bank_transfer", {
    enabled: true,
    title: "Bank transfer",
    description: "Transfer the full amount",
    instructions: "Use the order number as your reference.",
    bankAccounts: [
      { accountName: "Store", accountNumber: "server-account", bankName: "Fixture Bank" },
    ],
    allowedShippingMethodIds: [],
  });
  expect((await setItem(owner, "offline-variant", 1)).status).toBe(200);
  const checkout = await confirmShopper(owner, undefined, "Call on arrival");
  const before = await getAs(systemContext("inspect stock before offline order creation"), {
    collection: "product_variant",
    id: "offline-variant",
  });
  expect(before?.doc.inventory).toBe(5);

  const createInput = {
    token: owner,
    method: "POST" as const,
    input: { checkoutId: checkout.id, method: "bank_transfer" as const },
  };
  const [created, retry] = await Promise.all([
    operation("tancommerceCreateOfflineOrder", createInput),
    operation("tancommerceCreateOfflineOrder", createInput),
  ]);
  expect(created.status).toBe(200);
  const createdBody = await created.json();
  expect(createdBody).toMatchObject({
    result: {
      orderId: checkout.id,
      checkoutId: checkout.id,
      method: "bank_transfer",
      status: "unpaid",
      amount: 2500,
      currency: "USD",
    },
  });
  expect(retry.status).toBe(200);
  expect(await retry.json()).toEqual(createdBody);
  expect(
    (
      await getAs(systemContext("inspect offline checkout note"), {
        collection: "order",
        id: checkout.id,
      })
    )?.doc.customerNote,
  ).toBe("Call on arrival");
  const wrongMethodRetry = await operation("tancommerceCreateOfflineOrder", {
    token: owner,
    method: "POST",
    input: { checkoutId: checkout.id, method: "cheque" },
  });
  expect(wrongMethodRetry.status).toBe(409);
  expect(
    (
      await getAs(systemContext("verify offline order retry had one stock effect"), {
        collection: "product_variant",
        id: "offline-variant",
      })
    )?.doc.inventory,
  ).toBe(4);
  const order = await getAs(systemContext("inspect created offline order"), {
    collection: "order",
    id: checkout.id,
  });
  expect(order?.doc).toMatchObject({
    placedAt: expect.any(String),
    amount: 2500,
    currency: "USD",
    status: "on-hold",
    paymentStatus: "unpaid",
    offlinePayment: {
      method: "bank_transfer",
      title: "Bank transfer",
      instructions: "Use the order number as your reference.",
      bankAccounts: [{ accountNumber: "server-account" }],
      dueAmount: 2500,
      currency: "USD",
    },
  });
  expect(
    (
      await getAs(systemContext("verify allocated offline inventory"), {
        collection: "product_variant",
        id: "offline-variant",
      })
    )?.doc.inventory,
  ).toBe(4);
  expect(
    await (
      await operation("tancommerceGetCheckoutStatus", {
        token: owner,
        input: { checkoutId: checkout.id },
      })
    ).json(),
  ).toMatchObject({ result: { paymentStatus: "pending", orderId: null } });
  expect(providerInitialize).not.toHaveBeenCalled();
});

it("creates an offline order with an explicit managed-stock backorder quantity", async () => {
  offlineStaffAuthorization.mockResolvedValue(true);
  const product = await getAs(systemContext("set an offline checkout product cost"), {
    collection: "product",
    id: "offline-product",
  });
  if (!product) {
    throw new Error("The offline fixture product is missing.");
  }
  await commitDocument("product", "offline-product", { ...product.doc, costCents: 600 });
  await saveSettings("bank_transfer", {
    enabled: true,
    title: "Bank transfer",
    description: "Transfer the full amount",
    instructions: "Use the order number as your reference.",
    bankAccounts: [
      { accountName: "Store", accountNumber: "server-account", bankName: "Fixture Bank" },
    ],
    allowedShippingMethodIds: [],
  });
  await writeVariant("offline-variant", { inventory: 0, backorders: "notify" });
  expect((await setItem(owner, "offline-variant", 2)).status).toBe(200);
  const checkout = await confirmShopper(owner);

  const created = await operation("tancommerceCreateOfflineOrder", {
    token: owner,
    method: "POST",
    input: { checkoutId: checkout.id, method: "bank_transfer" },
  });
  expect(created.status).toBe(200);
  expect(
    await getAs(systemContext("inspect offline backorder order"), {
      collection: "order",
      id: checkout.id,
    }),
  ).toMatchObject({
    doc: {
      items: [
        {
          variantId: "offline-variant",
          quantity: 2,
          backorderedQuantity: 2,
          unitCostAmount: 600,
        },
      ],
    },
  });
  expect(
    (
      await getAs(systemContext("inspect offline backorder inventory"), {
        collection: "product_variant",
        id: "offline-variant",
      })
    )?.doc.inventory,
  ).toBe(0);
});

it("emails the confirmed shopper about an offline backorder without changing unpaid status", async () => {
  offlineStaffAuthorization.mockResolvedValue(true);
  await saveSettings("bank_transfer", {
    enabled: true,
    title: "Bank transfer",
    description: "Transfer the full amount",
    instructions: "Use the order number as your reference.",
    bankAccounts: [
      { accountName: "Store", accountNumber: "server-account", bankName: "Fixture Bank" },
    ],
    allowedShippingMethodIds: [],
  });
  await writeVariant("offline-variant", { inventory: 0, backorders: "notify" });
  expect((await setItem(owner, "offline-variant", 2)).status).toBe(200);
  const checkout = await confirmShopper(owner, "offline-buyer@example.test");
  const sent: Array<MailMessage> = [];
  setMailAdapter({
    send: async (message) => {
      sent.push(message);
      return {};
    },
  });

  const created = await operation("tancommerceCreateOfflineOrder", {
    token: owner,
    method: "POST",
    input: { checkoutId: checkout.id, method: "bank_transfer" },
  });
  expect(created.status).toBe(200);
  expect(
    await getAs(systemContext("verify offline backorder customer contact"), {
      collection: "order",
      id: checkout.id,
    }),
  ).toMatchObject({
    doc: {
      customerEmail: "offline-buyer@example.test",
      paymentStatus: "unpaid",
      items: [{ variantId: "offline-variant", quantity: 2, backorderedQuantity: 2 }],
    },
  });
  await runEventDispatch();
  expect(await processDueCustomerBackorderEmails(Date.now() + 1)).toMatchObject({ sent: 1 });
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    to: "offline-buyer@example.test",
    text: expect.stringContaining("2 × Offline test product"),
  });
  expect(
    await getAs(systemContext("verify offline backorder did not mark payment paid"), {
      collection: "order",
      id: checkout.id,
    }),
  ).toMatchObject({ doc: { paymentStatus: "unpaid" } });
});

it("rejects zero-total and marketplace offline-order creation without stock effects", async () => {
  offlineStaffAuthorization.mockResolvedValue(true);
  await saveSettings("bank_transfer", {
    enabled: true,
    title: "Bank transfer",
    description: "Transfer the full amount",
    instructions: "Use the order number as your reference.",
    bankAccounts: [
      { accountName: "Store", accountNumber: "server-account", bankName: "Fixture Bank" },
    ],
    allowedShippingMethodIds: [],
  });
  await commitDocument("product", "zero-product", {
    title: "Free digital product",
    productType: "digital",
    published: true,
  });
  await writeVariant("zero-variant", { product: "zero-product", priceCents: 0, inventory: 5 });
  expect((await setItem(zeroShopper, "zero-variant", 1)).status).toBe(200);
  const zeroCheckout = await confirmShopper(zeroShopper);
  const zeroOrder = await operation("tancommerceCreateOfflineOrder", {
    token: zeroShopper,
    method: "POST",
    input: { checkoutId: zeroCheckout.id, method: "bank_transfer" },
  });
  expect(zeroOrder.status).not.toBe(200);
  expect(
    (
      await getAs(systemContext("verify zero-total checkout was not converted"), {
        collection: "order",
        id: zeroCheckout.id,
      })
    )?.doc.offlinePayment,
  ).toEqual({});
  expect(
    (
      await getAs(systemContext("verify zero-total stock remains correct"), {
        collection: "product_variant",
        id: "zero-variant",
      })
    )?.doc.inventory,
  ).toBe(4);

  expect((await setItem(otherShopper, "offline-variant", 1)).status).toBe(200);
  const marketplaceCheckout = await confirmShopper(otherShopper);
  const attempt = await getAs(systemContext("tag checkout as marketplace for failure test"), {
    collection: checkoutAttemptCollection.name,
    id: marketplaceCheckout.id,
  });
  expect(attempt).not.toBeNull();
  await commitDocument(checkoutAttemptCollection.name, marketplaceCheckout.id, {
    ...attempt!.doc,
    marketplaceEnabled: true,
    published: false,
  });
  const marketplaceOrder = await operation("tancommerceCreateOfflineOrder", {
    token: otherShopper,
    method: "POST",
    input: { checkoutId: marketplaceCheckout.id, method: "bank_transfer" },
  });
  expect(marketplaceOrder.status).not.toBe(200);
  expect(
    await getAs(systemContext("verify marketplace checkout made no offline order"), {
      collection: "order",
      id: marketplaceCheckout.id,
    }),
  ).toBeNull();
  expect(
    (
      await getAs(systemContext("verify marketplace rejection preserved stock"), {
        collection: "product_variant",
        id: "offline-variant",
      })
    )?.doc.inventory,
  ).toBe(5);
  expect(providerInitialize).not.toHaveBeenCalled();
});

it("revalidates current settings and exposes order instructions only to the owner or authorized staff", async () => {
  offlineStaffAuthorization.mockResolvedValue(true);
  await saveSettings("bank_transfer", {
    enabled: true,
    title: "Bank transfer",
    description: "Transfer the full amount",
    instructions: "Use the order number as your reference.",
    bankAccounts: [{ accountName: "Store", accountNumber: "private-42", bankName: "Fixture Bank" }],
    allowedShippingMethodIds: [],
  });
  expect((await setItem(owner, "offline-variant", 1)).status).toBe(200);
  const checkout = await confirmShopper(owner);

  await saveSettings(
    "bank_transfer",
    {
      enabled: false,
      title: "Bank transfer",
      description: "Transfer the full amount",
      instructions: "Changed after checkout confirmation.",
      bankAccounts: [
        { accountName: "Store", accountNumber: "private-42", bankName: "Fixture Bank" },
      ],
      allowedShippingMethodIds: [],
    },
    1,
  );
  const disabled = await operation("tancommerceCreateOfflineOrder", {
    token: owner,
    method: "POST",
    input: { checkoutId: checkout.id, method: "bank_transfer" },
  });
  expect(disabled.status).toBe(409);
  expect(
    await getAs(systemContext("verify disabled offline method did not create an order"), {
      collection: "order",
      id: checkout.id,
    }),
  ).toBeNull();

  await saveSettings(
    "bank_transfer",
    {
      enabled: true,
      title: "Bank transfer",
      description: "Transfer the full amount",
      instructions: "Updated instructions after confirmation.",
      bankAccounts: [
        { accountName: "Store", accountNumber: "private-42", bankName: "Fixture Bank" },
      ],
      allowedShippingMethodIds: [],
    },
    2,
  );
  const tampered = await operation("tancommerceCreateOfflineOrder", {
    token: owner,
    method: "POST",
    input: {
      checkoutId: checkout.id,
      method: "bank_transfer",
      amount: 1,
      instructions: "Attacker-provided payment instructions",
    },
  });
  expect(tampered.status).toBe(400);
  const created = await operation("tancommerceCreateOfflineOrder", {
    token: owner,
    method: "POST",
    input: { checkoutId: checkout.id, method: "bank_transfer" },
  });
  expect(created.status).toBe(200);

  const ownerRead = await operation("tancommerceGetOfflinePaymentOrder", {
    token: owner,
    input: { orderId: checkout.id },
  });
  expect(ownerRead.status).toBe(200);
  expect(await ownerRead.json()).toMatchObject({
    result: {
      orderId: checkout.id,
      paymentStatus: "unpaid",
      amount: 2500,
      currency: "USD",
      offlinePayment: {
        instructions: "Updated instructions after confirmation.",
        bankAccounts: [{ accountNumber: "private-42" }],
        settingsRevision: 3,
      },
    },
  });
  const foreignRead = await operation("tancommerceGetOfflinePaymentOrder", {
    token: otherShopper,
    input: { orderId: checkout.id },
  });
  expect(foreignRead.status).toBe(404);
  const anonymousRead = await operation("tancommerceGetOfflinePaymentOrder", {
    input: { orderId: checkout.id },
  });
  expect(anonymousRead.status).toBe(401);

  const staffRead = await operation("tancommerceGetOfflinePaymentOrderForStaff", {
    token: admin,
    input: { orderId: checkout.id },
  });
  expect(staffRead.status).toBe(200);
  expect(await staffRead.json()).toMatchObject({
    result: {
      orderId: checkout.id,
      offlinePayment: { instructions: "Updated instructions after confirmation." },
    },
  });
  expect(offlineStaffAuthorization).toHaveBeenLastCalledWith(
    expect.objectContaining({ action: "read_order", orderId: checkout.id }),
  );
  offlineStaffAuthorization.mockResolvedValue(false);
  const denied = await operation("tancommerceGetOfflinePaymentOrderForStaff", {
    token: deniedStaff,
    input: { orderId: checkout.id },
  });
  expect(denied.status).toBe(403);
  expect(await denied.text()).not.toContain("private-42");
});

it("rejects foreign-shopper offline order creation without touching inventory", async () => {
  offlineStaffAuthorization.mockResolvedValue(true);
  await saveSettings("bank_transfer", {
    enabled: true,
    title: "Bank transfer",
    description: "Transfer the full amount",
    instructions: "Use the order number as your reference.",
    bankAccounts: [{ accountName: "Store", accountNumber: "private-42", bankName: "Fixture Bank" }],
    allowedShippingMethodIds: [],
  });
  expect((await setItem(owner, "offline-variant", 1)).status).toBe(200);
  const checkout = await confirmShopper(owner);
  const foreignCreate = await operation("tancommerceCreateOfflineOrder", {
    token: otherShopper,
    method: "POST",
    input: { checkoutId: checkout.id, method: "bank_transfer" },
  });
  expect(foreignCreate.status).toBe(404);
  expect(
    (
      await getAs(systemContext("verify foreign offline order creation left stock unchanged"), {
        collection: "product_variant",
        id: "offline-variant",
      })
    )?.doc.inventory,
  ).toBe(5);
});

it("does not create an offline order after an online provider checkout has started", async () => {
  offlineStaffAuthorization.mockResolvedValue(true);
  await saveSettings("bank_transfer", {
    enabled: true,
    title: "Bank transfer",
    description: "Transfer the full amount",
    instructions: "Use the order number as your reference.",
    bankAccounts: [{ accountName: "Store", accountNumber: "private-42", bankName: "Fixture Bank" }],
    allowedShippingMethodIds: [],
  });
  expect((await setItem(owner, "offline-variant", 1)).status).toBe(200);
  const checkout = await confirmShopper(owner);
  const attempt = await getAs(
    systemContext("mark the checkout as already started with a provider"),
    {
      collection: checkoutAttemptCollection.name,
      id: checkout.id,
    },
  );
  expect(attempt).not.toBeNull();
  await commitDocument(checkoutAttemptCollection.name, checkout.id, {
    ...attempt!.doc,
    providerAttempt: { provider: "offline-fixture", sessionId: "started-session" },
    published: false,
  });
  const offline = await operation("tancommerceCreateOfflineOrder", {
    token: owner,
    method: "POST",
    input: { checkoutId: checkout.id, method: "bank_transfer" },
  });
  expect(offline.status).toBe(409);
  expect(
    await getAs(systemContext("verify online checkout prevented offline order"), {
      collection: "order",
      id: checkout.id,
    }),
  ).toBeNull();
  expect(providerInitialize).not.toHaveBeenCalled();
});

it("rejects offline-order creation after the shopper changes the selected delivery method", async () => {
  offlineStaffAuthorization.mockResolvedValue(true);
  await saveSettings("bank_transfer", {
    enabled: true,
    title: "Bank transfer",
    description: "Transfer the full amount",
    instructions: "Use the order number as your reference.",
    bankAccounts: [{ accountName: "Store", accountNumber: "private-42", bankName: "Fixture Bank" }],
    allowedShippingMethodIds: ["delivery"],
  });
  await createShippingMethods();
  expect((await setItem(owner, "offline-variant", 1)).status).toBe(200);
  expect((await setDestination(owner)).status).toBe(200);
  expect((await setShippingMethod(owner, "delivery")).status).toBe(200);
  const checkout = await confirmShopper(owner);
  expect((await setShippingMethod(owner, "pickup")).status).toBe(200);
  const created = await operation("tancommerceCreateOfflineOrder", {
    token: owner,
    method: "POST",
    input: { checkoutId: checkout.id, method: "bank_transfer" },
  });
  expect(created.status).toBe(409);
  expect(
    await getAs(systemContext("verify changed delivery selection made no order"), {
      collection: "order",
      id: checkout.id,
    }),
  ).toBeNull();
  expect(
    (
      await getAs(systemContext("verify changed delivery selection preserved stock"), {
        collection: "product_variant",
        id: "offline-variant",
      })
    )?.doc.inventory,
  ).toBe(5);
});
