import { commitDocument } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { context, guest, op, otherShopper, owner } from "./checkout-fixture.ts";
import { exportSavedProductLists } from "../src/shopper-product-lists.ts";
import { z } from "zod";

const save = (token: string, input: object) =>
  op("tancommerceSaveMyProductList", { token, input, method: "POST" });
const read = (token: string) => op("tancommerceGetMyProductLists", { token });
const rename = (token: string, input: object) =>
  op("tancommerceRenameMyProductList", { token, input, method: "POST" });
const addSaved = (token: string, input: object) =>
  op("tancommerceAddSavedProductToCart", { token, input, method: "POST" });
const addSavedSelections = (token: string, input: object) =>
  op("tancommerceAddSavedSelectionsToCart", { token, input, method: "POST" });
const addSavedBatch = (token: string, input: object) =>
  op("tancommerceAddSavedProductsToCart", { token, input, method: "POST" });

async function products() {
  for (const [id, catalogVisibility, published] of [
    ["public", "visible", true],
    ["hidden", "hidden", true],
    ["draft", "visible", false],
  ] as const) {
    await commitDocument(
      "product",
      id,
      { title: id, catalogVisibility, published },
      { ctx: context },
    );
  }
}

it("creates, edits and deletes account lists without exposing another shopper's data", async () => {
  await products();
  const response = await save(owner, { name: " Gifts ", productIds: ["public"] });
  expect(response.status).toBe(200);
  const list = z
    .object({
      result: z.object({ id: z.uuid(), name: z.string(), productIds: z.array(z.string()) }),
    })
    .parse(await response.json()).result;
  expect(list.name).toBe("Gifts");
  expect(
    z.object({ result: z.array(z.unknown()) }).parse(await (await read(otherShopper)).json())
      .result,
  ).toEqual([]);
  expect((await save(otherShopper, { ...list, name: "stolen" })).status).toBe(404);
  expect((await save(owner, { ...list, name: "Updated", productIds: [] })).status).toBe(200);
  const deletion = await op("tancommerceDeleteMyProductList", {
    token: owner,
    input: { id: list.id },
    method: "POST",
  });
  expect(deletion.status).toBe(200);
  expect(
    z.object({ result: z.array(z.unknown()) }).parse(await (await read(owner)).json()).result,
  ).toEqual([]);
}, 30_000);

it("rejects guests, forged fields, duplicate and hidden products, and exports only the owner data", async () => {
  await products();
  expect((await save(guest, { name: "Guest", productIds: ["public"] })).status).toBe(401);
  expect(
    (await save(owner, { name: "Bad", productIds: ["public"], owner: otherShopper })).status,
  ).toBe(400);
  expect((await save(owner, { name: "Bad", productIds: ["public", "public"] })).status).toBe(400);
  for (const id of ["hidden", "draft", "missing"]) {
    expect((await save(owner, { name: "Bad", productIds: [id] })).status).toBe(404);
  }
  expect((await save(owner, { name: "Saved", productIds: ["public"] })).status).toBe(200);
  expect(await exportSavedProductLists("tancommerce", "shopper:first")).toHaveLength(1);
  expect(await exportSavedProductLists("other-store", "shopper:first")).toEqual([]);
  await commitDocument(
    "product",
    "public",
    { title: "public", published: false },
    { ctx: context },
  );
  const response = await op("tancommerceGetMyProductLists", { token: owner });
  expect(z.object({ result: z.array(z.unknown()) }).parse(await response.json()).result).toEqual([
    expect.objectContaining({ productIds: [] }),
  ]);
  expect(await exportSavedProductLists("tancommerce", "shopper:first")).toEqual([
    expect.objectContaining({ productIds: ["public"] }),
  ]);
}, 30_000);

it("renames only the owner's list without removing products that became unavailable", async () => {
  await products();
  const response = await save(owner, { name: "Original", productIds: ["public"] });
  const list = z.object({ result: z.object({ id: z.uuid() }) }).parse(await response.json()).result;
  await commitDocument(
    "product",
    "public",
    { title: "public", published: false },
    { ctx: context },
  );
  expect((await rename(guest, { ...list, name: "Guest" })).status).toBe(401);
  expect((await rename(otherShopper, { ...list, name: "Stolen" })).status).toBe(404);
  expect((await rename(owner, { ...list, name: " " })).status).toBe(400);
  expect((await rename(owner, { ...list, name: "New", productIds: [] })).status).toBe(400);
  expect((await rename(owner, { ...list, name: " New " })).status).toBe(200);
  expect(await exportSavedProductLists("tancommerce", "shopper:first")).toEqual([
    { ...list, name: "New", productIds: ["public"] },
  ]);
}, 30_000);

it("adds only an owned saved simple product using current catalog prices and stock", async () => {
  await commitDocument("product", "saved-simple", {
    title: "Saved cup",
    productType: "simple",
    published: true,
  });
  await commitDocument("product_variant", "saved-variant", {
    product: "saved-simple",
    sku: "SAVED",
    currency: "USD",
    priceCents: 1200,
    inventory: 2,
    isActive: true,
    published: true,
  });
  const response = await save(owner, { name: "Saved", productIds: ["saved-simple"] });
  const { id } = z
    .object({ result: z.object({ id: z.uuid() }) })
    .parse(await response.json()).result;
  const input = { listId: id, productId: "saved-simple" };
  expect((await addSaved(guest, input)).status).toBe(401);
  expect((await addSaved(otherShopper, input)).status).toBe(404);
  expect((await addSaved(owner, { ...input, productId: "mug" })).status).toBe(404);
  expect((await addSaved(owner, { ...input, price: 1 })).status).toBe(400);
  await commitDocument("product", "saved-variable", {
    title: "Variable cup",
    productType: "variable",
    published: true,
  });
  const variableList = await save(owner, { name: "Options", productIds: ["saved-variable"] });
  const variableId = z
    .object({ result: z.object({ id: z.uuid() }) })
    .parse(await variableList.json()).result.id;
  expect((await addSaved(owner, { listId: variableId, productId: "saved-variable" })).status).toBe(
    409,
  );
  for (const quantity of [1, 2]) {
    const added = await addSaved(owner, input);
    expect(added.status).toBe(200);
    expect(await added.json()).toMatchObject({
      result: { items: [{ variantId: "saved-variant", quantity, unitAmount: 1200 }] },
    });
  }
  expect((await addSaved(owner, input)).status).toBe(409);
  await commitDocument(
    "product",
    "saved-simple",
    { title: "Saved cup", published: false },
    { ctx: context },
  );
  expect((await addSaved(owner, input)).status).toBe(404);
}, 30_000);

it("adds a selected saved variation with server validation and preserves the list", async () => {
  await commitDocument(
    "product_attribute",
    "color",
    { name: "Color", published: true },
    { ctx: context },
  );
  for (const id of ["blue", "red"]) {
    await commitDocument(
      "product_attribute_term",
      id,
      { name: id, attribute: "color", published: true },
      { ctx: context },
    );
  }
  await commitDocument(
    "product",
    "shirt",
    { title: "Shirt", productType: "variable", attributeTerms: ["blue", "red"], published: true },
    { ctx: context },
  );
  await commitDocument(
    "product_variant",
    "any-color",
    {
      product: "shirt",
      sku: "ANY",
      variationAnyAttributes: ["color"],
      currency: "USD",
      priceCents: 1200,
      inventory: 3,
      isActive: true,
      published: true,
    },
    { ctx: context },
  );
  const response = await save(owner, { name: "Shirts", productIds: ["shirt"] });
  const { id } = z
    .object({ result: z.object({ id: z.uuid() }) })
    .parse(await response.json()).result;
  const input = { listId: id, productId: "shirt", attributeTermIds: ["blue"] };
  expect((await addSaved(guest, input)).status).toBe(401);
  expect((await addSaved(otherShopper, input)).status).toBe(404);
  expect((await addSaved(owner, { listId: id, productId: "shirt" })).status).toBe(409);
  expect((await addSaved(owner, { ...input, attributeTermIds: ["foreign"] })).status).toBe(409);
  expect((await addSaved(owner, { ...input, variantId: "forged" })).status).toBe(400);
  const added = await addSaved(owner, input);
  expect(added.status).toBe(200);
  expect(await added.json()).toMatchObject({
    result: {
      items: [
        { variantId: "any-color", quantity: 1, unitAmount: 1200, attributeTermIds: ["blue"] },
      ],
    },
  });
  expect((await addSaved(owner, input)).status).toBe(200);
  expect((await addSaved(owner, { ...input, attributeTermIds: ["red"] })).status).toBe(409);
  expect(await exportSavedProductLists("tancommerce", "shopper:first")).toEqual([
    { id, name: "Shirts", productIds: ["shirt"] },
  ]);
  await commitDocument(
    "product_variant",
    "any-color",
    {
      product: "shirt",
      sku: "ANY",
      variationAnyAttributes: ["color"],
      currency: "USD",
      priceCents: 1500,
      inventory: 3,
      isActive: true,
      published: true,
    },
    { ctx: context },
  );
  const repriced = await addSaved(owner, input);
  expect(repriced.status).toBe(200);
  expect(await repriced.json()).toMatchObject({
    result: { items: [{ variantId: "any-color", quantity: 3, unitAmount: 1500 }] },
  });
  expect((await addSaved(owner, input)).status).toBe(409);
}, 45_000);

it("adds a saved batch atomically and rejects unavailable or foreign products", async () => {
  for (const id of ["cup", "plate"]) {
    await commitDocument(
      "product",
      id,
      { title: id, productType: "simple", published: true },
      { ctx: context },
    );
    await commitDocument(
      "product_variant",
      id + "-variant",
      {
        product: id,
        sku: id,
        currency: "USD",
        priceCents: 1000,
        inventory: 1,
        isActive: true,
        published: true,
      },
      { ctx: context },
    );
  }
  await commitDocument(
    "product",
    "variable",
    { title: "Variable", productType: "variable", published: true },
    { ctx: context },
  );
  const response = await save(owner, { name: "Table", productIds: ["cup", "plate", "variable"] });
  const { id } = z
    .object({ result: z.object({ id: z.uuid() }) })
    .parse(await response.json()).result;
  const input = { listId: id, productIds: ["cup", "plate"] };
  expect((await addSavedBatch(guest, input)).status).toBe(401);
  expect((await addSavedBatch(otherShopper, input)).status).toBe(404);
  expect((await addSavedBatch(owner, { ...input, productIds: ["cup", "cup"] })).status).toBe(400);
  expect((await addSavedBatch(owner, { ...input, productIds: ["cup", "foreign"] })).status).toBe(
    404,
  );
  expect((await addSavedBatch(owner, { ...input, productIds: ["cup", "variable"] })).status).toBe(
    409,
  );
  const emptyCart = await op("tancommerceGetCart", { token: owner });
  expect(await emptyCart.json()).toMatchObject({ result: { items: [] } });
  const added = await addSavedBatch(owner, input);
  expect(added.status).toBe(200);
  expect(await added.json()).toMatchObject({
    result: {
      items: [
        { variantId: "cup-variant", quantity: 1 },
        { variantId: "plate-variant", quantity: 1 },
      ],
    },
  });
  expect((await addSavedBatch(owner, input)).status).toBe(409);
  const cart = await op("tancommerceGetCart", { token: owner });
  expect(await cart.json()).toMatchObject({
    result: {
      items: [
        { variantId: "cup-variant", quantity: 1 },
        { variantId: "plate-variant", quantity: 1 },
      ],
    },
  });
  expect(await exportSavedProductLists("tancommerce", "shopper:first")).toEqual([
    { id, name: "Table", productIds: ["cup", "plate", "variable"] },
  ]);
}, 45_000);

it("adds selected saved variations and simple products atomically", async () => {
  await commitDocument(
    "product_attribute",
    "color",
    { name: "Color", published: true },
    { ctx: context },
  );
  for (const id of ["blue", "red"]) {
    await commitDocument(
      "product_attribute_term",
      id,
      { name: id, attribute: "color", published: true },
      { ctx: context },
    );
  }
  await commitDocument(
    "product",
    "shirt",
    {
      title: "Shirt",
      productType: "variable",
      attributeTerms: ["blue", "red"],
      published: true,
    },
    { ctx: context },
  );
  await commitDocument(
    "product_variant",
    "any-shirt",
    {
      product: "shirt",
      sku: "ANY-SHIRT",
      variationAnyAttributes: ["color"],
      currency: "USD",
      priceCents: 1500,
      inventory: 2,
      isActive: true,
      published: true,
    },
    { ctx: context },
  );
  await commitDocument(
    "product",
    "cup",
    { title: "Cup", productType: "simple", published: true },
    { ctx: context },
  );
  await commitDocument(
    "product_variant",
    "cup-variant",
    {
      product: "cup",
      sku: "CUP",
      currency: "USD",
      priceCents: 1000,
      inventory: 1,
      isActive: true,
      published: true,
    },
    { ctx: context },
  );
  const response = await save(owner, { name: "Batch", productIds: ["cup", "shirt"] });
  const { id } = z
    .object({ result: z.object({ id: z.uuid() }) })
    .parse(await response.json()).result;
  const input = {
    listId: id,
    selections: [{ productId: "cup" }, { productId: "shirt", attributeTermIds: ["blue"] }],
  };
  expect((await addSavedSelections(guest, input)).status).toBe(401);
  expect((await addSavedSelections(otherShopper, input)).status).toBe(404);
  expect(
    (
      await addSavedSelections(owner, {
        ...input,
        selections: [...input.selections, { productId: "cup" }],
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await addSavedSelections(owner, {
        ...input,
        selections: [{ productId: "cup" }, { productId: "foreign" }],
      })
    ).status,
  ).toBe(404);
  expect(
    (
      await addSavedSelections(owner, {
        ...input,
        selections: [{ productId: "cup" }, { productId: "shirt", attributeTermIds: ["foreign"] }],
      })
    ).status,
  ).toBe(409);
  expect(
    (
      await addSavedSelections(owner, {
        ...input,
        selections: [{ productId: "cup", variantId: "forged" }],
      })
    ).status,
  ).toBe(400);
  expect(await (await op("tancommerceGetCart", { token: owner })).json()).toMatchObject({
    result: { items: [] },
  });
  const added = await addSavedSelections(owner, input);
  expect(added.status).toBe(200);
  expect(await added.json()).toMatchObject({
    result: {
      items: [
        { variantId: "cup-variant", quantity: 1, unitAmount: 1000 },
        { variantId: "any-shirt", quantity: 1, unitAmount: 1500, attributeTermIds: ["blue"] },
      ],
    },
  });
  expect(
    (
      await addSavedSelections(owner, {
        ...input,
        selections: [{ productId: "shirt", attributeTermIds: ["red"] }],
      })
    ).status,
  ).toBe(409);
  expect((await addSavedSelections(owner, input)).status).toBe(409);
  expect(await (await op("tancommerceGetCart", { token: owner })).json()).toMatchObject({
    result: {
      items: [
        { variantId: "cup-variant", quantity: 1 },
        { variantId: "any-shirt", quantity: 1, attributeTermIds: ["blue"] },
      ],
    },
  });
  expect(await exportSavedProductLists("tancommerce", "shopper:first")).toEqual([
    { id, name: "Batch", productIds: ["cup", "shirt"] },
  ]);
}, 45_000);

const setSavedSelection = (token: string, input: object) =>
  op("tancommerceSetMySavedProductSelection", { token, input, method: "POST" });

it("persists a selected variation for a saved product and revalidates it when moving to the cart", async () => {
  await commitDocument(
    "product_attribute",
    "color",
    { name: "Color", published: true },
    { ctx: context },
  );
  for (const id of ["blue", "red"]) {
    await commitDocument(
      "product_attribute_term",
      id,
      { name: id, attribute: "color", published: true },
      { ctx: context },
    );
  }
  await commitDocument(
    "product",
    "shirt",
    {
      title: "Shirt",
      productType: "variable",
      attributeTerms: ["blue", "red"],
      published: true,
    },
    { ctx: context },
  );
  await commitDocument(
    "product_variant",
    "any-shirt",
    {
      product: "shirt",
      sku: "ANY-SHIRT",
      variationAnyAttributes: ["color"],
      currency: "USD",
      priceCents: 1500,
      inventory: 2,
      isActive: true,
      published: true,
    },
    { ctx: context },
  );
  const response = await save(owner, { name: "Shirts", productIds: ["shirt"] });
  const { id } = z
    .object({ result: z.object({ id: z.uuid() }) })
    .parse(await response.json()).result;
  const input = { listId: id, productId: "shirt", attributeTermIds: ["blue"] };
  expect((await setSavedSelection(guest, input)).status).toBe(401);
  expect((await setSavedSelection(otherShopper, input)).status).toBe(404);
  expect((await setSavedSelection(owner, { ...input, attributeTermIds: ["foreign"] })).status).toBe(
    409,
  );
  expect((await setSavedSelection(owner, { ...input, variantId: "forged" })).status).toBe(400);
  expect((await setSavedSelection(owner, input)).status).toBe(200);
  expect(await (await read(owner)).json()).toMatchObject({
    result: [
      {
        id,
        productIds: ["shirt"],
        selections: [{ productId: "shirt", attributeTermIds: ["blue"] }],
      },
    ],
  });
  expect((await save(owner, { id, name: "Renamed", productIds: ["shirt"] })).status).toBe(200);
  expect((await setSavedSelection(owner, { ...input, attributeTermIds: ["red"] })).status).toBe(
    200,
  );
  expect(await (await read(owner)).json()).toMatchObject({
    result: [
      {
        selections: [
          { productId: "shirt", attributeTermIds: ["blue"] },
          { productId: "shirt", attributeTermIds: ["red"] },
        ],
      },
    ],
  });
  expect((await addSaved(owner, { listId: id, productId: "shirt" })).status).toBe(409);
  expect(
    (await addSavedSelections(owner, { listId: id, selections: [{ productId: "shirt" }] })).status,
  ).toBe(409);
  expect(
    (await setSavedSelection(owner, { ...input, attributeTermIds: ["red"], remove: true })).status,
  ).toBe(200);
  const added = await addSavedSelections(owner, {
    listId: id,
    selections: [{ productId: "shirt" }],
  });
  expect(added.status).toBe(200);
  expect(await added.json()).toMatchObject({
    result: { items: [{ variantId: "any-shirt", attributeTermIds: ["blue"], quantity: 1 }] },
  });
  expect((await setSavedSelection(owner, { ...input, attributeTermIds: null })).status).toBe(200);
  expect((await addSaved(owner, { listId: id, productId: "shirt" })).status).toBe(409);
}, 45_000);

it("moves saved products into the cart atomically and preserves the list on failure", async () => {
  await commitDocument("product", "move-cup", {
    title: "Cup",
    productType: "simple",
    published: true,
  });
  await commitDocument("product_variant", "move-cup-variant", {
    product: "move-cup",
    sku: "MOVE-CUP",
    currency: "USD",
    priceCents: 1700,
    inventory: 1,
    isActive: true,
    published: true,
  });
  const response = await save(owner, { name: "Move", productIds: ["move-cup"] });
  const { id } = z
    .object({ result: z.object({ id: z.uuid() }) })
    .parse(await response.json()).result;
  const input = { listId: id, selections: [{ productId: "move-cup" }], move: true };
  expect((await addSavedSelections(guest, input)).status).toBe(401);
  expect((await addSavedSelections(otherShopper, input)).status).toBe(404);
  expect(
    (await addSavedSelections(owner, { ...input, selections: [{ productId: "forged" }] })).status,
  ).toBe(404);
  await commitDocument(
    "product_variant",
    "move-cup-variant",
    {
      product: "move-cup",
      sku: "MOVE-CUP",
      currency: "USD",
      priceCents: 1900,
      inventory: 0,
      isActive: true,
      published: true,
    },
    { ctx: context },
  );
  expect((await addSavedSelections(owner, input)).status).not.toBe(200);
  expect(await exportSavedProductLists("tancommerce", "shopper:first")).toEqual([
    { id, name: "Move", productIds: ["move-cup"] },
  ]);
  await commitDocument(
    "product_variant",
    "move-cup-variant",
    {
      product: "move-cup",
      sku: "MOVE-CUP",
      currency: "USD",
      priceCents: 1900,
      inventory: 1,
      isActive: true,
      published: true,
    },
    { ctx: context },
  );
  const moved = await addSavedSelections(owner, input);
  expect(moved.status).toBe(200);
  expect(await moved.json()).toMatchObject({
    result: { items: [{ variantId: "move-cup-variant", quantity: 1, unitAmount: 1900 }] },
  });
  expect(await exportSavedProductLists("tancommerce", "shopper:first")).toEqual([
    { id, name: "Move", productIds: [] },
  ]);
  expect((await addSavedSelections(owner, input)).status).toBe(404);
  const cart = await op("tancommerceGetCart", { token: owner });
  expect(await cart.json()).toMatchObject({
    result: { items: [{ variantId: "move-cup-variant", quantity: 1 }] },
  });
}, 30_000);

it("moves only the selected saved variation and retains other choices", async () => {
  await commitDocument("product_attribute", "move-color", { name: "Color", published: true });
  for (const id of ["move-blue", "move-red"]) {
    await commitDocument("product_attribute_term", id, {
      name: id,
      attribute: "move-color",
      published: true,
    });
  }
  await commitDocument("product", "move-shirt", {
    title: "Shirt",
    productType: "variable",
    attributeTerms: ["move-blue", "move-red"],
    published: true,
  });
  await commitDocument("product_variant", "move-any", {
    product: "move-shirt",
    sku: "MOVE-ANY",
    variationAnyAttributes: ["move-color"],
    currency: "USD",
    priceCents: 2500,
    inventory: 5,
    isActive: true,
    published: true,
  });
  const response = await save(owner, {
    name: "Colors",
    productIds: ["move-shirt"],
    selections: [
      { productId: "move-shirt", attributeTermIds: ["move-blue"] },
      { productId: "move-shirt", attributeTermIds: ["move-red"] },
    ],
  });
  const { id } = z
    .object({ result: z.object({ id: z.uuid() }) })
    .parse(await response.json()).result;
  const input = {
    listId: id,
    move: true,
    selections: [{ productId: "move-shirt", attributeTermIds: ["move-blue"] }],
  };
  const moved = await addSavedSelections(owner, input);
  expect(moved.status).toBe(200);
  expect(await moved.json()).toMatchObject({
    result: { items: [{ variantId: "move-any", attributeTermIds: ["move-blue"] }] },
  });
  expect(await exportSavedProductLists("tancommerce", "shopper:first")).toEqual([
    {
      id,
      name: "Colors",
      productIds: ["move-shirt"],
      selections: [{ productId: "move-shirt", attributeTermIds: ["move-red"] }],
    },
  ]);
  expect((await addSavedSelections(owner, input)).status).toBe(409);
}, 30_000);
