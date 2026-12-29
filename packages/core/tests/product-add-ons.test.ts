import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument, getStorage, publicContext } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { createPostgresStorage } from "@tanstack/cms-store-postgres";
import { afterEach, expect, it } from "vite-plus/test";
import { z } from "zod";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";
import {
  describeProductAddOnOrderLine,
  productAddOnsCms,
  productAddOnsPricing,
} from "../../product-add-ons/src/index.ts";
import { readAuthorizedStoreOrder } from "../src/order-administration.ts";
import { settleStripeCheckout } from "../src/checkout-settlement.ts";
import { stripeEventIds } from "../src/payment-provider/stripe-event-identity.ts";
import { orderAdministrationOps } from "../src/order-administration-ops.ts";
import { productAddOnsDefinition } from "../../product-add-ons/src/definition.ts";

let dataDir: string | undefined;
afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
});

async function read(productId: string) {
  const url = new URL("https://shop.example/api/cms/v1/ops/tancommerceGetProductAddOns");
  url.searchParams.set("input", JSON.stringify({ productId }));
  return createCmsApiHandler()(new Request(url));
}

async function commerceOp(name: string, input: object, method: "GET" | "POST") {
  const url = new URL(`https://shop.example/api/cms/v1/ops/${name}`);
  if (method === "GET") {
    url.searchParams.set("input", JSON.stringify(input));
  }
  return createCmsApiHandler()(
    new Request(
      url,
      method === "POST"
        ? {
            method,
            headers: { origin: url.origin, "content-type": "application/json" },
            body: JSON.stringify(input),
          }
        : { method },
    ),
  );
}

const set = (configuration: object) =>
  commerceOp(
    "tancommerceSetCartItem",
    {
      variantId: "sand",
      quantity: 2,
      configuration,
    },
    "POST",
  );

const quote = async () => {
  const response = await commerceOp("tancommerceGetCheckoutQuote", {}, "GET");
  expect(response.status).toBe(200);
  return z
    .object({
      result: z.object({
        version: z.string(),
        subtotal: z.int(),
        payableAmount: z.int(),
        items: z.array(z.object({ lineSubtotal: z.int() })),
      }),
    })
    .parse(await response.json()).result;
};

const confirm = (version: string) =>
  commerceOp(
    "tancommerceConfirmCheckout",
    {
      quoteVersion: version,
      requestId: randomUUID(),
    },
    "POST",
  );

it("keeps merchant configuration private and returns only applicable public fields", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "product-add-ons-"));
  const postgresUrl = process.env.TANCOMMERCE_TEST_POSTGRES_URL;
  const commerce = createTancommerceDefinition({ cart: true });
  defineCms(
    defineCmsDefinition({ collections: [], plugins: [commerce, productAddOnsDefinition] }),
    {
      blockTypes: [],
      events: { dispatch: "manual" },
      plugins: [
        tancommerce({
          definition: commerce,
          resolveCartOwner: () => "shopper",
          resolveShopperKind: () => "account",
          saveForLater: true,
          itemPricingExtensions: [
            productAddOnsPricing({ displayPrices: { cart: true, order: true } }),
          ],
        }),
        productAddOnsCms(),
      ],
      storage: postgresUrl
        ? () => createPostgresStorage({ connectionString: postgresUrl })
        : createPgliteStorage,
      dataDir,
      auth: { getUser: () => null },
    },
  );
  await commitDocument("product_category", "gifts", { name: "Gifts", published: true });
  await commitDocument("product", "mug", { title: "Mug", categories: ["gifts"], published: true });
  await commitDocument("product", "draft", { title: "Draft", published: false });
  const fields = [
    {
      key: "wrap",
      label: "Wrap",
      description: "<strong>Gift wrap</strong><script>evil()</script>",
      type: "choice",
      required: true,
      options: [
        { key: "box", label: "Box", price: { mode: "flat", amount: 500, currency: "USD" } },
        { key: "old", label: "Old", hidden: true },
      ],
    },
    {
      key: "date",
      label: "Gift date",
      type: "date",
      minDate: "2028-02-01",
      maxDate: "2028-02-29",
      price: { mode: "flat", amount: 100, currency: "USD" },
    },
    {
      key: "contribution",
      label: "Contribution",
      type: "customer-price",
      currency: "USD",
      minAmount: 100,
      maxAmount: 500,
    },
  ];
  const group = {
    name: "Private group",
    scope: "global",
    categoryIds: ["gifts"],
    enabled: true,
    fields,
    published: false,
  };
  await commitDocument("product_add_on_group", "gifts", group);
  await expect(
    commitDocument("product_add_on_group", "leak", { ...group, published: true }),
  ).rejects.toThrow();
  await expect(
    commitDocument("product_add_on_group", "bad", { ...group, fields: [] }),
  ).rejects.toThrow();
  await expect(
    commitDocument("product_add_on_group", "invalid-draft", {
      ...group,
      enabled: false,
      fields: "invalid JSON draft",
    }),
  ).rejects.toThrow();
  const response = await read("mug");
  expect(response.status).toBe(200);
  const body = await response.text();
  expect(body).toContain('"box"');
  expect(body).not.toContain("Private group");
  expect(body).not.toContain("evil()");
  expect(body).toContain('"descriptionContent"');
  expect(body).toContain('"tag":"strong"');
  expect(body).not.toContain('"old"');
  expect((await read("draft")).status).toBe(404);
  await commitDocument("product_variant", "sand", {
    product: "mug",
    sku: "SAND",
    currency: "USD",
    priceCents: 100,
    inventory: 20,
    published: true,
  });
  expect((await set({})).status).toBe(409);
  expect(
    (await set({ "product-add-ons": [{ groupId: "gifts", fieldKey: "wrap", value: "old" }] }))
      .status,
  ).toBe(409);
  expect(
    (
      await set({
        "product-add-ons": [
          { groupId: "gifts", fieldKey: "wrap", value: "box" },
          { groupId: "gifts", fieldKey: "date", value: "2028-02-29" },
          { groupId: "gifts", fieldKey: "contribution", value: "3.25" },
        ],
      })
    ).status,
  ).toBe(200);
  const currentCart = await commerceOp("tancommerceGetCart", {}, "GET");
  expect(currentCart.status).toBe(200);
  const cart = z
    .object({
      result: z.object({
        items: z.array(
          z.object({
            configuration: z.object({
              "product-add-ons": z.array(
                z.object({
                  priceDisplay: z
                    .object({
                      amount: z.int(),
                      currency: z.string(),
                      cart: z.boolean(),
                      order: z.boolean(),
                    })
                    .optional(),
                }),
              ),
            }),
          }),
        ),
      }),
    })
    .parse(await currentCart.json());
  expect(
    cart.result.items[0]?.configuration["product-add-ons"].map((entry) => entry.priceDisplay),
  ).toEqual(
    [500, 100, 325].map((amount) => ({ amount, currency: "USD", cart: true, order: true })),
  );
  const savedItem = { variantId: "sand" };
  expect((await commerceOp("tancommerceSaveCartItemForLater", savedItem, "POST")).status).toBe(200);
  expect((await commerceOp("tancommerceRestoreSavedCartItem", savedItem, "POST")).status).toBe(200);
  const before = await quote();
  expect(before).toMatchObject({
    subtotal: 1125,
    payableAmount: 1125,
    items: [{ lineSubtotal: 1125 }],
  });
  await commitDocument("product_add_on_group", "gifts", {
    ...group,
    fields: [
      {
        ...fields[0],
        options: [
          { key: "box", label: "Box", price: { mode: "flat", amount: 800, currency: "USD" } },
        ],
      },
      fields[1],
      fields[2],
    ],
  });
  expect((await confirm(before.version)).status).toBe(409);
  const fresh = await quote();
  expect(fresh).toMatchObject({ subtotal: 1425, payableAmount: 1425 });
  expect((await confirm(fresh.version)).status).toBe(200);
}, 30_000);
import { randomUUID } from "node:crypto";

const orderOperation = (allowed: boolean, describe = true) => {
  const op = orderAdministrationOps({
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
    authorize: async () => allowed,
    ...(describe ? { describeOrderLine: describeProductAddOnOrderLine } : null),
  }).find(({ name }) => name === "tancommerceGetAdminOrder");
  if (!op || op.name !== "tancommerceGetAdminOrder") {
    throw new Error("Missing order operation");
  }
  return op;
};

it("shows purchased add-ons only to authorized staff without reading current settings", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "product-add-ons-order-"));
  const postgresUrl = process.env.TANCOMMERCE_TEST_POSTGRES_URL;
  const commerce = createTancommerceDefinition({ cart: true });
  defineCms(
    defineCmsDefinition({ collections: [], plugins: [commerce, productAddOnsDefinition] }),
    {
      blockTypes: [],
      events: { dispatch: "manual" },
      plugins: [
        tancommerce({
          definition: commerce,
          resolveCartOwner: () => "addon-order-shopper",
          itemPricingExtensions: [productAddOnsPricing({ displayPrices: { order: true } })],
        }),
        productAddOnsCms(),
      ],
      storage: postgresUrl
        ? () => createPostgresStorage({ connectionString: postgresUrl })
        : createPgliteStorage,
      dataDir,
      auth: { getUser: () => null },
    },
  );
  await commitDocument("product", "addon-order-mug", { title: "Mug", published: true });
  await commitDocument("product_variant", "addon-order-sand", {
    product: "addon-order-mug",
    sku: "ADDON-ORDER-SAND",
    currency: "USD",
    priceCents: 100,
    inventory: 20,
    published: true,
  });
  const group = {
    name: "Private group",
    scope: "product",
    productId: "addon-order-mug",
    enabled: true,
    fields: [
      {
        key: "engraving",
        label: "Engraving",
        type: "text",
        price: { mode: "flat", amount: 25, currency: "USD" },
      },
    ],
    published: false,
  };
  await commitDocument("product_add_on_group", "gift", group);
  expect(
    (
      await commerceOp(
        "tancommerceSetCartItem",
        {
          variantId: "addon-order-sand",
          quantity: 2,
          configuration: {
            "product-add-ons": [{ groupId: "gift", fieldKey: "engraving", value: "<Alice>" }],
          },
        },
        "POST",
      )
    ).status,
  ).toBe(200);
  const response = await confirm((await quote()).version);
  expect(response.status).toBe(200);
  const { result } = z
    .object({ result: z.object({ id: z.string(), status: z.literal("reserved") }) })
    .parse(await response.json());
  const account = "acct_addonfixture";
  const sessionId = "cs_test_addonfixture";
  const intentId = "pi_addonfixture";
  const eventId = "evt_addonfixture";
  const attempt = await (await getStorage()).getDocument("checkout_attempt", result.id);
  if (!attempt) {
    throw new Error("Checkout attempt missing");
  }
  await commitDocument(
    "checkout_attempt",
    result.id,
    {
      ...attempt.doc,
      stripeAccountId: account,
      stripeSessionId: sessionId,
      stripeSessionOptions: { livemode: false },
    },
    { expectedRevision: z.int().positive().parse(attempt.doc._revision) },
  );
  const notice = {
    stripeEventId: eventId,
    stripeAccountId: account,
    checkoutAttemptId: result.id,
    stripeSessionId: sessionId,
    stripePaymentIntentId: intentId,
    amount: 225,
    currency: "USD",
    livemode: false,
    outcome: "paid" as const,
  };
  const durableId = stripeEventIds(account, eventId, false).scoped;
  await commitDocument("payment_confirmation", durableId, {
    ...notice,
    processingState: "pending",
    published: false,
  });
  const stripe = {
    retrieveSession: async () => ({
      id: sessionId,
      mode: "payment",
      status: "complete",
      livemode: false,
      amount_total: 225,
      currency: "usd",
      payment_status: "paid",
      payment_intent: intentId,
    }),
    retrievePaymentIntent: async () => ({
      id: intentId,
      livemode: false,
      status: "succeeded",
      amount_received: 225,
      currency: "usd",
    }),
  };
  expect(await settleStripeCheckout(durableId, notice, stripe)).toBe("processed");
  expect(await settleStripeCheckout(durableId, notice, stripe)).toBe("processed");
  await commitDocument("product_add_on_group", "gift", {
    ...group,
    enabled: false,
    fields: [{ key: "engraving", label: "Renamed after purchase", type: "text" }],
  });
  const staff: CmsOpContext = {
    actor: "api" as const,
    request: new Request("https://shop.example"),
    access: publicContext(),
    session: {
      isAuthenticated: true,
      isAdmin: true,
      role: "admin",
      user: { id: "staff" },
      permissions: ["content.read", "content.publish"],
    },
  };
  const detail = await orderOperation(true).run({ orderId: result.id }, staff);
  expect(detail.items[0].descriptions).toEqual([{ label: "Engraving", value: "<Alice> ($0.25)" }]);
  expect(detail.items[0]).not.toHaveProperty("configuration");
  expect(JSON.stringify(detail)).not.toContain("Private group");
  await expect(
    readAuthorizedStoreOrder({
      orderId: result.id,
      authorize: () => true,
      describeOrderLine: () => [{ label: "", value: "invalid" }],
    }),
  ).rejects.toMatchObject({ code: "INTERNAL" });
  let projected = false;
  await expect(
    readAuthorizedStoreOrder({
      orderId: result.id,
      authorize: () => false,
      describeOrderLine: () => {
        projected = true;
        return [];
      },
    }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(projected).toBe(false);
  expect(
    (await orderOperation(true, false).run({ orderId: result.id }, staff)).items[0],
  ).not.toHaveProperty("descriptions");
  await expect(orderOperation(false).run({ orderId: result.id }, staff)).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  await expect(
    orderOperation(true).run(
      { orderId: result.id },
      {
        ...staff,
        session: { ...staff.session, permissions: ["content.publish"] },
      },
    ),
  ).rejects.toThrow();
}, 30_000);
