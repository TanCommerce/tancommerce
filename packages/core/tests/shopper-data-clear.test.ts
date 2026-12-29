import { randomUUID } from "node:crypto";
import { commitDocument, getStorage } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { cartId } from "../src/cart-store.ts";
import { savedCartItemsId } from "../src/saved-cart-items.ts";
import { shopperListsKey } from "../src/shopper-product-lists.ts";
import { clearShopperSavedData, previewShopperSavedDataClear } from "../src/shopper-data-clear.ts";
import "./checkout-fixture.ts";

const allow = async () => true;
const deny = async () => false;

it("clears only authorized current saved data and rejects stale requests", async () => {
  const subject = { store: "clear-store", owner: "shopper-a", requestId: randomUUID() };
  const other = shopperListsKey(subject.store, "shopper-b");
  const lists = shopperListsKey(subject.store, subject.owner);
  const saved = savedCartItemsId(subject.store, subject.owner);
  const book = cartId(subject.store, subject.owner);
  await commitDocument("shopper_product_lists", lists, {
    ownerKey: lists,
    lists: [{ name: "List" }],
    published: false,
  });
  await commitDocument("shopper_product_lists", other, {
    ownerKey: other,
    lists: [{ name: "Other" }],
    published: false,
  });
  await commitDocument("saved_cart_items", saved, {
    ownerKey: saved,
    saved: { entries: [{ variantId: "v" }] },
    published: false,
  });
  await commitDocument("shopper_shipping_address_book", book, {
    book: { addresses: [{ id: "a", address: { city: "Private" } }], defaultId: "a" },
    published: false,
  });
  await expect(previewShopperSavedDataClear(subject, deny)).rejects.toThrow("did not authorize");
  const preview = await previewShopperSavedDataClear(subject, allow);
  expect(preview.counts).toEqual({ lists: 1, savedItems: 1, addresses: 1 });
  const input = { ...subject, previewToken: preview.previewToken };
  await expect(clearShopperSavedData(input, deny)).rejects.toThrow("did not authorize");
  await commitDocument("shopper_product_lists", lists, {
    ownerKey: lists,
    lists: [{ name: "Changed" }],
    published: false,
  });
  await expect(clearShopperSavedData(input, allow)).rejects.toThrow("changed");
  const fresh = await previewShopperSavedDataClear(subject, allow);
  expect(
    await clearShopperSavedData({ ...subject, previewToken: fresh.previewToken }, allow),
  ).toEqual({
    counts: { lists: 1, savedItems: 1, addresses: 1 },
  });
  const storage = await getStorage();
  expect((await storage.getDocument("shopper_product_lists", lists))?.doc.lists).toEqual([]);
  expect((await storage.getDocument("saved_cart_items", saved))?.doc.saved).toEqual({
    entries: [],
  });
  expect((await storage.getDocument("shopper_shipping_address_book", book))?.doc.book).toEqual({
    addresses: [],
    defaultId: null,
  });
  expect((await storage.getDocument("shopper_product_lists", other))?.doc.lists).toEqual([
    { name: "Other" },
  ]);
  await expect(
    clearShopperSavedData({ ...subject, previewToken: fresh.previewToken }, allow),
  ).rejects.toThrow("changed");
});
