import { expect, it, vi } from "vite-plus/test";
import { publicContext } from "@tanstack/cms-core/server";
import type { CmsOpContext } from "@tanstack/cms-core";
import { savedCartItemOps } from "../src/saved-cart-items.ts";
import { z } from "zod";
import {
  context,
  guest,
  op,
  otherShopper,
  owner,
  setItem,
  writeVariant,
} from "./checkout-fixture.ts";
import { commitDocument, listAs } from "@tanstack/cms-core/server";

it("rejects agent and API-key sessions before resolving account identity", async () => {
  const resolveOwner = vi.fn(async () => "account:alice");
  const resolveKind = vi.fn(() => "account" as const);
  const [read, ...mutations] = savedCartItemOps("store", resolveOwner, resolveKind);
  const base: CmsOpContext = {
    actor: "api",
    request: new Request("https://store.example.test"),
    access: publicContext(),
    session: {
      isAuthenticated: true,
      isAdmin: false,
      role: "shopper",
      user: { id: "alice" },
      permissions: [],
    },
  };
  for (const context of [
    { ...base, actor: "agent" },
    { ...base, session: { ...base.session, agent: "agent" } },
    { ...base, session: { ...base.session, scope: { apiKeyId: "key" } } },
  ]) {
    await expect(read.run({}, context)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    for (const operation of mutations) {
      await expect(operation.run({ variantId: "sand" }, context)).rejects.toMatchObject({
        code: "UNAUTHORIZED",
      });
    }
  }
  expect(resolveKind).not.toHaveBeenCalled();
  expect(resolveOwner).not.toHaveBeenCalled();
});

const change = (name: string, token: string, variantId = "sand") =>
  op(name, { token, method: "POST", input: { variantId } });
const saved = async (token: string) => {
  const response = await op("tancommerceGetSavedCartItems", { token });
  expect(response.status).toBe(200);
  return z
    .object({
      result: z.array(
        z.object({
          variantId: z.string(),
          productId: z.string(),
          quantity: z.int(),
          attributeTermIds: z.array(z.string()).optional(),
        }),
      ),
    })
    .parse(await response.json()).result;
};
const cart = async (token: string) => {
  const response = await op("tancommerceGetCart", { token });
  return z
    .object({
      result: z.object({
        items: z.array(
          z.object({
            variantId: z.string(),
            quantity: z.int(),
            unitAmount: z.int(),
          }),
        ),
      }),
    })
    .parse(await response.json()).result.items;
};

it("moves account cart lines, isolates owners and restores at current prices", async () => {
  await setItem(owner, "sand", 2);
  expect((await change("tancommerceSaveCartItemForLater", owner)).status).toBe(200);
  expect(await cart(owner)).toEqual([]);
  expect(await saved(owner)).toEqual([{ variantId: "sand", productId: "mug", quantity: 2 }]);
  expect(await saved(otherShopper)).toEqual([]);
  expect((await change("tancommerceRestoreSavedCartItem", otherShopper)).status).toBe(404);
  expect((await op("tancommerceGetSavedCartItems", { token: guest })).status).toBe(401);
  expect((await change("tancommerceSaveCartItemForLater", guest)).status).toBe(401);
  expect(
    (
      await op("tancommerceSaveCartItemForLater", {
        token: owner,
        method: "POST",
        input: { variantId: "sand", quantity: 100 },
      })
    ).status,
  ).toBe(400);
  await writeVariant("sand", { priceCents: 2700, inventory: 4 });
  expect((await change("tancommerceRestoreSavedCartItem", owner)).status).toBe(200);
  expect(await saved(owner)).toEqual([]);
  expect(await cart(owner)).toEqual([
    expect.objectContaining({ variantId: "sand", quantity: 2, unitAmount: 2700 }),
  ]);
  expect(
    (await listAs(context, { collection: "saved_cart_items" })).items.every(
      ({ doc }) => doc.published !== true,
    ),
  ).toBe(true);
}, 30_000);

it("retains unavailable items on failed restore and prevents duplicate concurrent moves", async () => {
  await setItem(owner, "sand", 2);
  const responses = await Promise.all([
    change("tancommerceSaveCartItemForLater", owner),
    change("tancommerceSaveCartItemForLater", owner),
  ]);
  expect(responses.filter(({ status }) => status === 200)).toHaveLength(1);
  expect(await saved(owner)).toHaveLength(1);
  await writeVariant("sand", { inventory: 0 });
  expect((await change("tancommerceRestoreSavedCartItem", owner)).status).not.toBe(200);
  expect(await saved(owner)).toHaveLength(1);
  expect(await cart(owner)).toEqual([]);
  expect((await change("tancommerceRemoveSavedCartItem", owner)).status).toBe(200);
  expect(await saved(owner)).toEqual([]);
}, 30_000);

it("preserves wildcard variation selections and exports saved items only to the owner", async () => {
  for (const id of ["color", "size"]) {
    await commitDocument("product_attribute", id, { name: id, published: true }, { ctx: context });
  }
  for (const [id, attribute] of [
    ["blue", "color"],
    ["large", "size"],
  ] as const) {
    await commitDocument(
      "product_attribute_term",
      id,
      { name: id, attribute, published: true },
      { ctx: context },
    );
  }
  await commitDocument(
    "product",
    "shirt",
    {
      title: "Shirt",
      productType: "variable",
      attributeTerms: ["blue", "large"],
      published: true,
    },
    { ctx: context },
  );
  await commitDocument(
    "product_variant",
    "any-color",
    {
      product: "shirt",
      sku: "any-color",
      variationAttributeTerms: ["large"],
      variationAnyAttributes: ["color"],
      published: true,
      isActive: true,
      currency: "USD",
      priceCents: 1500,
      inventory: 10,
      virtual: true,
    },
    { ctx: context },
  );
  expect(
    (
      await op("tancommerceSetCartItem", {
        token: owner,
        method: "POST",
        input: { variantId: "any-color", quantity: 2, attributeTermIds: ["large", "blue"] },
      })
    ).status,
  ).toBe(200);
  expect((await change("tancommerceSaveCartItemForLater", owner, "any-color")).status).toBe(200);
  expect(await saved(owner)).toEqual([
    {
      variantId: "any-color",
      productId: "shirt",
      quantity: 2,
      attributeTermIds: ["blue", "large"],
    },
  ]);
  const exported = await op("tancommerceExportMyCommerceDataPage", {
    token: owner,
    method: "POST",
    input: { limit: 25 },
  });
  expect(
    z
      .object({ result: z.object({ savedCartItems: z.array(z.unknown()) }) })
      .parse(await exported.json()).result.savedCartItems,
  ).toEqual(await saved(owner));
  expect((await change("tancommerceRestoreSavedCartItem", owner, "any-color")).status).toBe(200);
  const response = await op("tancommerceGetCart", { token: owner });
  expect(
    z
      .object({
        result: z.object({ items: z.array(z.object({ attributeTermIds: z.array(z.string()) })) }),
      })
      .parse(await response.json()).result.items[0]?.attributeTermIds,
  ).toEqual(["blue", "large"]);
}, 30_000);
