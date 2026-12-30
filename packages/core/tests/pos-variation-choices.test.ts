import { randomUUID } from "node:crypto";
import { commitDocument, getAs, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import { expect, it } from "vite-plus/test";
import { op, posFixture, setAdjustments, staff, viewer } from "./checkout-fixture.ts";

posFixture.enabled = true;

async function seed() {
  for (const id of ["color", "size"]) {
    await commitDocument("product_attribute", id, { name: id, published: true });
  }
  for (const [id, attribute] of [
    ["red", "color"],
    ["blue", "color"],
    ["large", "size"],
  ]) {
    await commitDocument("product_attribute_term", id, { name: id, attribute, published: true });
  }
  await commitDocument("product", "shirt", {
    title: "Shirt",
    productType: "variable",
    attributeTerms: ["red", "blue", "large"],
    catalogVisibility: "hidden",
    published: true,
  });
  for (const [id, terms, any, order] of [
    ["red-shirt", ["red", "large"], [], 0],
    ["any-shirt", ["large"], ["color"], 1],
  ] as const) {
    await commitDocument("product_variant", id, {
      product: "shirt",
      sku: id,
      currency: "USD",
      priceCents: 1000,
      inventory: 5,
      variationAttributeTerms: [...terms],
      variationAnyAttributes: [...any],
      variationMenuOrder: order,
      published: true,
    });
  }
}
const choices = (variantId: string, token = staff) =>
  op("tancommerceGetPosVariationChoices", { token, input: { variantId } });
const quote = (variantId: string, attributeTermIds?: Array<string>) =>
  op("tancommerceQuotePosCart", {
    token: staff,
    method: "POST",
    input: { locationId: "store-us", items: [{ variantId, quantity: 1, attributeTermIds }] },
  });

const complete = (input: object) =>
  op("tancommerceCompletePosCashSale", { token: staff, method: "POST", input });

it("exposes only allowed POS variation choices and resolves selected wildcard precedence", async () => {
  await seed();
  setAdjustments({ shipping: 0, discount: 0, tax: 0 });
  expect((await choices("any-shirt", viewer)).status).toBe(403);
  expect((await choices("missing")).status).toBe(409);
  const wildcard = await choices("any-shirt");
  expect(wildcard.status, await wildcard.clone().text()).toBe(200);
  expect(await wildcard.json()).toMatchObject({
    result: {
      requiresSelection: true,
      attributes: [
        { id: "color", terms: [{ id: "blue" }, { id: "red" }] },
        { id: "size", terms: [{ id: "large" }] },
      ],
    },
  });
  expect(await (await choices("red-shirt")).json()).toMatchObject({
    result: {
      requiresSelection: false,
      attributes: [
        { id: "color", terms: [{ id: "red" }] },
        { id: "size", terms: [{ id: "large" }] },
      ],
    },
  });
  expect((await quote("any-shirt", ["blue", "large"])).status).toBe(200);
  expect((await quote("any-shirt", ["red", "large"])).status).toBe(409);
  expect((await quote("any-shirt", ["blue"])).status).toBe(409);
  expect((await quote("any-shirt")).status).toBe(409);
  expect((await quote("red-shirt", ["blue", "large"])).status).toBe(409);
});

it("rechecks wildcard precedence before cash completion", async () => {
  await seed();
  setAdjustments({ shipping: 0, discount: 0, tax: 0 });
  const response = await quote("any-shirt", ["blue", "large"]);
  expect(response.status, await response.clone().text()).toBe(200);
  const { version } = z
    .object({ result: z.object({ version: z.string() }) })
    .parse(await response.json()).result;
  const sale = {
    locationId: "store-us",
    items: [{ variantId: "any-shirt", quantity: 1, attributeTermIds: ["blue", "large"] }],
    quoteVersion: version,
    requestId: randomUUID(),
    cashReceived: 1000,
  };
  const paid = await complete(sale);
  expect(paid.status, await paid.clone().text()).toBe(200);
  const { orderId } = z
    .object({ result: z.object({ orderId: z.string() }) })
    .parse(await paid.json()).result;
  const order = await getAs(systemContext("Verify selected POS variation"), {
    collection: "order",
    id: orderId,
  });
  expect(order?.doc).toMatchObject({
    items: [{ variantId: "any-shirt", attributeTermIds: ["blue", "large"] }],
  });
  await commitDocument("product_variant", "blue-shirt", {
    product: "shirt",
    sku: "blue-shirt",
    currency: "USD",
    priceCents: 1000,
    inventory: 5,
    variationAttributeTerms: ["blue", "large"],
    variationAnyAttributes: [],
    variationMenuOrder: 0,
    published: true,
  });
  expect((await complete({ ...sale, requestId: randomUUID() })).status).toBe(409);
  expect((await quote("blue-shirt", ["blue", "large"])).status).toBe(200);
});

it("rejects POS-hidden and downloadable choices and accepts simple products", async () => {
  for (const [id, extra] of [
    ["simple", {}],
    ["hidden", { posVisible: false }],
    ["download", { downloadFiles: [{ assetId: "private-file", name: "Guide" }] }],
  ] as const) {
    await commitDocument("product", id, {
      title: id,
      productType: "simple",
      published: true,
      ...extra,
    });
    await commitDocument("product_variant", `${id}-v`, {
      product: id,
      sku: `${id}-v`,
      currency: "USD",
      priceCents: 100,
      inventory: 1,
      published: true,
    });
  }
  expect(await (await choices("simple-v")).json()).toMatchObject({
    result: { requiresSelection: false, attributes: [] },
  });
  expect((await choices("hidden-v")).status).toBe(409);
  expect((await choices("download-v")).status).toBe(409);
});
