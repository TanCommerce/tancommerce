import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { createPostgresStorage } from "@tanstack/cms-store-postgres";
import { afterEach, expect, it } from "vite-plus/test";
import { z } from "zod";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";
import { productAddOnsCms, productAddOnsPricing } from "../../product-add-ons/src/index.ts";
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
          itemPricingExtensions: [productAddOnsPricing()],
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
});
import { randomUUID } from "node:crypto";
