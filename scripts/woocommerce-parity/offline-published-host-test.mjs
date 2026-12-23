import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { createScopedPaymentProviderRegistry } from "tancommerce/payment-provider";
import { createTancommerceDefinition, tancommerce } from "tancommerce";

const origin = "https://published-offline.example.test";
const methods = ["bank_transfer", "cheque", "cod"];
const providerCalls = [];
const providerScope = {
  marketplace: "published-offline-test",
  account: "fixture-merchant",
  environment: "test",
};
const providerRegistry = createScopedPaymentProviderRegistry();
providerRegistry.register(providerScope, {
  id: "fixture-provider",
  label: "Fixture provider",
  scope: providerScope,
  capabilities: { hostedCheckout: true },
  checkoutSupport: { currencies: ["USD"], paymentMethods: [], features: [] },
  initHostedCheckout: async () => {
    providerCalls.push("started");
    return { provider: "fixture-provider", url: `${origin}/pay` };
  },
  verifyWebhook: async () => null,
});

let dataDirectory;

function cookieValue(request, key) {
  return request.headers.get("cookie")?.match(new RegExp(`(?:^|;\\s*)${key}=([^;]+)`))?.[1];
}

function operation(name, input, cookie, method = "GET") {
  const url = new URL(`/api/cms/v1/ops/${name}`, origin);
  if (method === "GET") {
    url.searchParams.set("input", JSON.stringify(input));
  }
  const headers = new Headers({ origin, cookie, "content-type": "application/json" });
  return createCmsApiHandler()(
    new Request(url, {
      method,
      headers,
      ...(method === "POST" ? { body: JSON.stringify(input) } : null),
    }),
  );
}

try {
  const packageJson = JSON.parse(
    await readFile(
      new URL("./node_modules/tancommerce/package.json", `file://${process.cwd()}/`),
      "utf8",
    ),
  );
  assert.equal(packageJson.version, "0.1.1");

  dataDirectory = await mkdtemp(join(tmpdir(), "tancommerce-published-offline-host-"));
  const definition = createTancommerceDefinition({ cart: true });
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    plugins: [
      tancommerce({
        definition,
        resolveCartOwner: (request) => {
          const shopper = cookieValue(request, "shopper");
          return shopper ? `shopper:${shopper}` : null;
        },
        offlinePayments: {
          authorize: ({ session }) => session.user?.id === "staff-admin",
        },
        providerCheckout: {
          registry: providerRegistry,
          scope: providerScope,
          providerId: "fixture-provider",
          requirements: { style: "hosted", currency: "USD", paymentMethods: [], features: [] },
          successUrl: `${origin}/checkout/result`,
          cancelUrl: `${origin}/checkout`,
          verify: async () => ({ status: "unresolved" }),
        },
        resolveCheckoutAdjustments: ({ shippingMethodId }) => ({
          shipping: 0,
          discount: 0,
          tax: 0,
          shippingMethodId,
        }),
      }),
    ],
    storage: createPgliteStorage,
    dataDir: dataDirectory,
    auth: {
      getUser: ({ request }) =>
        cookieValue(request, "staff") === "admin"
          ? {
              id: "staff-admin",
              name: "Test staff",
              email: "staff@example.test",
              role: "admin",
            }
          : null,
    },
  });

  await commitDocument("product", "mug", { title: "Mug", published: true });
  await commitDocument("product_variant", "mug-sand", {
    product: "mug",
    sku: "SAND",
    currency: "USD",
    priceCents: 2300,
    inventory: methods.length,
    published: true,
  });

  for (const [index, method] of methods.entries()) {
    const shopperCookie = `shopper=buyer-${method}`;
    const staffCookie = "staff=admin";
    const title =
      method === "bank_transfer"
        ? "Direct bank transfer"
        : method === "cheque"
          ? "Cheque"
          : "Cash on delivery";
    const settings = {
      enabled: true,
      title,
      description: `Published artifact ${method} journey.`,
      instructions: `Use the order ID for ${method}.`,
      allowedShippingMethodIds: method === "cod" ? ["delivery"] : [],
      expectedRevision: 0,
      ...(method === "bank_transfer"
        ? {
            bankAccounts: [
              { accountName: "Store", accountNumber: "test-account", bankName: "Test Bank" },
            ],
          }
        : null),
      ...(method === "cod" ? { allowVirtualOrders: false } : null),
    };
    const saved = await operation(
      "tancommerceSaveOfflinePaymentSettings",
      { method, settings },
      staffCookie,
      "POST",
    );
    assert.equal(saved.status, 200, `${method} settings can be saved by authorized staff`);

    if (method === "cod") {
      await commitDocument("shipping_zone", "host-zone", {
        name: "Host delivery zone",
        order: 0,
        locations: [],
        postcodes: [],
        published: false,
      });
      await commitDocument("shipping_method", "delivery", {
        name: "Courier delivery",
        zone: "host-zone",
        type: "flat",
        taxStatus: "none",
        order: 0,
        flatRateAmountMinor: 0,
        flatRateCurrency: "USD",
        enabled: true,
        published: false,
      });
    }

    const add = await operation(
      "tancommerceSetCartItem",
      { variantId: "mug-sand", quantity: 1 },
      shopperCookie,
      "POST",
    );
    assert.equal(add.status, 200, `${method} cart item can be added`);

    if (method === "cod") {
      const destination = await operation(
        "tancommerceSetCheckoutDestination",
        { destination: { country: "US", region: "CA", city: "San Francisco" } },
        shopperCookie,
        "POST",
      );
      assert.equal(destination.status, 200);
      const shipping = await operation(
        "tancommerceSetCheckoutShippingMethod",
        { shippingMethodId: "delivery" },
        shopperCookie,
        "POST",
      );
      assert.equal(shipping.status, 200);
    }

    const quote = await operation("tancommerceGetCheckoutQuote", {}, shopperCookie);
    assert.equal(quote.status, 200, `${method} quote is available`);
    const quoteVersion = (await quote.json()).result.version;
    const confirmed = await operation(
      "tancommerceConfirmCheckout",
      { quoteVersion, requestId: randomUUID() },
      shopperCookie,
      "POST",
    );
    assert.equal(confirmed.status, 200, `${method} checkout is confirmed`);
    const checkoutId = (await confirmed.json()).result.id;

    const available = await operation(
      "tancommerceListOfflinePaymentMethods",
      { checkoutId },
      shopperCookie,
    );
    const availableMethods = (await available.json()).result.map((item) => item.method);
    assert.ok(availableMethods.includes(method), `${method} is currently eligible`);

    const created = await operation(
      "tancommerceCreateOfflineOrder",
      { checkoutId, method },
      shopperCookie,
      "POST",
    );
    assert.equal(created.status, 200, `${method} offline order is created`);
    assert.deepEqual(await created.json().then(({ result }) => [result.amount, result.currency]), [
      2300,
      "USD",
    ]);

    const ownOrder = await operation(
      "tancommerceGetOfflinePaymentOrder",
      { orderId: checkoutId },
      shopperCookie,
    );
    const ownOrderResult = (await ownOrder.json()).result;
    assert.equal(ownOrderResult.paymentStatus, "unpaid");
    assert.equal(ownOrderResult.offlinePayment.instructions, `Use the order ID for ${method}.`);
    if (method === "bank_transfer") {
      assert.equal(ownOrderResult.offlinePayment.bankAccounts[0].accountNumber, "test-account");
    }
    const foreignOrder = await operation(
      "tancommerceGetOfflinePaymentOrder",
      { orderId: checkoutId },
      "shopper=another-buyer",
    );
    assert.equal(foreignOrder.status, 404, `${method} order details stay owner-private`);

    const requestId = randomUUID();
    const receiptOperation =
      method === "cod" ? "tancommerceRecordCodCollection" : "tancommerceRecordOfflineReceipt";
    const receipt = await operation(
      receiptOperation,
      { orderId: checkoutId, requestId, amount: 2300, currency: "USD" },
      staffCookie,
      "POST",
    );
    assert.equal(receipt.status, 200, `${method} staff receipt is recorded`);
    const repeated = await operation(
      receiptOperation,
      { orderId: checkoutId, requestId, amount: 2300, currency: "USD" },
      staffCookie,
      "POST",
    );
    assert.deepEqual(
      await repeated.json(),
      await receipt.json(),
      `${method} receipt retry is idempotent`,
    );
    const staffOrder = await operation(
      "tancommerceGetOfflinePaymentOrderForStaff",
      { orderId: checkoutId },
      staffCookie,
    );
    const staffResult = (await staffOrder.json()).result;
    assert.equal(staffResult.paymentStatus, "paid");
    assert.equal(staffResult.receipt.outcome, method === "cod" ? "collected" : "cleared");

    process.stdout.write(`Passed published ${method} journey (${index + 1}/${methods.length}).\n`);
  }

  assert.deepEqual(providerCalls, [], "offline journeys never initialize an online provider");
  process.stdout.write(
    "Published tancommerce@0.1.1 offline host checks passed; receipts are synthetic.\n",
  );
} finally {
  await closeStore();
  if (dataDirectory) {
    await rm(dataDirectory, { recursive: true, force: true });
  }
}
