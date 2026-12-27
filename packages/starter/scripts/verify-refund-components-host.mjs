import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument, getAs, systemContext } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { createTancommerceDefinition, tancommerce } from "tancommerce";

const origin = "https://refund-components.example.test";
const directory = await mkdtemp(join(tmpdir(), "tancommerce-refund-components-"));
function operation(name, input, cookie, method = "POST") {
  const url = new URL(`/api/cms/v1/ops/${name}`, origin);
  if (method === "GET") {
    url.searchParams.set("input", JSON.stringify(input));
  }
  return createCmsApiHandler()(
    new Request(url, {
      method,
      headers: { origin, "content-type": "application/json", ...(cookie ? { cookie } : null) },
      ...(method === "POST" ? { body: JSON.stringify(input) } : null),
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
        resolveCartOwner: (request) =>
          request.headers.get("cookie") === "shopper=buyer" ? "shopper:buyer" : null,
        offlinePayments: { authorize: ({ session }) => session.user?.id === "staff-admin" },
        orderRefunds: { authorize: ({ session }) => session.user?.id === "staff-admin" },
        stripeCheckout: {
          successUrl: `${origin}/success`,
          cancelUrl: `${origin}/checkout`,
          resolveAdjustments: () => ({
            shipping: 200,
            discount: 0,
            tax: 30,
            taxBreakdown: {
              priceBasis: "exclusive",
              lines: [
                {
                  variantId: "mug-blue",
                  taxClass: "",
                  amount: 2300,
                  netAmount: 2300,
                  taxes: [],
                  taxAmount: 0,
                  grossAmount: 2300,
                },
              ],
              shipping: {
                taxClass: "",
                amount: 200,
                netAmount: 200,
                taxes: [{ rateId: "vat", amount: 20 }],
                taxAmount: 20,
                grossAmount: 220,
              },
              taxAmount: 30,
            },
            fees: [
              {
                id: "service",
                name: "Service",
                amount: 100,
                taxable: true,
                taxClass: "",
                taxes: [{ rateId: "vat", amount: 10 }],
                taxAmount: 10,
                grossAmount: 110,
              },
            ],
          }),
        },
      }),
    ],
  });
  await commitDocument("product", "mug", { title: "Mug", published: true });
  await commitDocument("product_variant", "mug-blue", {
    product: "mug",
    sku: "BLUE",
    currency: "USD",
    priceCents: 2300,
    inventory: 2,
    published: true,
  });
  const shopper = "shopper=buyer";
  const staff = "staff=admin";
  const settings = {
    enabled: true,
    title: "Bank transfer",
    description: "Bank transfer",
    instructions: "Use the order ID.",
    allowedShippingMethodIds: [],
    expectedRevision: 0,
    bankAccounts: [
      { accountName: "Test store", accountNumber: "test-account", bankName: "Test bank" },
    ],
  };
  const saved = await operation(
    "tancommerceSaveOfflinePaymentSettings",
    { method: "bank_transfer", settings },
    staff,
  );
  assert.equal(saved.status, 200, await saved.text());
  const add = await operation(
    "tancommerceSetCartItem",
    { variantId: "mug-blue", quantity: 1 },
    shopper,
  );
  assert.equal(add.status, 200, await add.text());
  const quote = await operation("tancommerceGetCheckoutQuote", {}, shopper, "GET");
  assert.equal(quote.status, 200, await quote.clone().text());
  const priced = (await quote.json()).result;
  assert.equal(priced.payableAmount, 2630);
  const confirmed = await operation(
    "tancommerceConfirmCheckout",
    { quoteVersion: priced.version, requestId: randomUUID() },
    shopper,
  );
  assert.equal(confirmed.status, 200, await confirmed.clone().text());
  const checkoutId = (await confirmed.json()).result.id;
  const created = await operation(
    "tancommerceCreateOfflineOrder",
    { checkoutId, method: "bank_transfer" },
    shopper,
  );
  assert.equal(created.status, 200, await created.clone().text());
  const receipt = await operation(
    "tancommerceRecordOfflineReceipt",
    { orderId: checkoutId, requestId: randomUUID(), amount: 2630, currency: "USD" },
    staff,
  );
  assert.equal(receipt.status, 200, await receipt.clone().text());
  const input = {
    orderId: checkoutId,
    requestId: randomUUID(),
    amount: 165,
    externalReference: "bank-partial",
    components: {
      items: [],
      shipping: true,
      shippingAmount: 110,
      fees: ["service"],
      feeAmounts: [{ id: "service", amount: 55 }],
    },
  };
  assert.equal((await operation("tancommerceRecordManualOrderRefund", input, shopper)).status, 403);
  const refund = await operation("tancommerceRecordManualOrderRefund", input, staff);
  assert.equal(refund.status, 200, await refund.clone().text());
  assert.equal((await refund.json()).result.refundedAmount, 165);
  const retry = await operation("tancommerceRecordManualOrderRefund", input, staff);
  assert.equal(retry.status, 200);
  assert.equal((await retry.json()).result.duplicate, true);
  const changed = await operation(
    "tancommerceRecordManualOrderRefund",
    {
      ...input,
      components: {
        ...input.components,
        shippingAmount: 111,
        feeAmounts: [{ id: "service", amount: 54 }],
      },
    },
    staff,
  );
  assert.equal(changed.status, 409);
  const order = await getAs(systemContext("verify refund ledger"), {
    collection: "order",
    id: checkoutId,
  });
  const entry = order.doc.refundLedger.entries[0];
  assert.equal(entry.components.shipping.taxAmount, 10);
  assert.equal(entry.components.fees[0].taxAmount, 5);
  const final = await operation(
    "tancommerceRecordManualOrderRefund",
    {
      orderId: checkoutId,
      requestId: randomUUID(),
      amount: 165,
      externalReference: "bank-final",
      components: { items: [], shipping: true, fees: ["service"] },
    },
    staff,
  );
  assert.equal(final.status, 200, await final.clone().text());
  const updated = await getAs(systemContext("verify refund ledger"), {
    collection: "order",
    id: checkoutId,
  });
  assert.equal(updated.doc.refundLedger.entries[1].components.shipping.taxAmount, 10);
  assert.equal(updated.doc.refundLedger.entries[1].components.fees[0].taxAmount, 5);
  process.stdout.write("Partial shipping and fee refund CMS host verification passed.\n");
} finally {
  await closeStore();
  await rm(directory, { recursive: true, force: true });
}
