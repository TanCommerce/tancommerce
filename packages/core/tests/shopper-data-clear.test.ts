import { randomUUID } from "node:crypto";
import { commitDocument, getStorage } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { cartId } from "../src/cart-store.ts";
import { savedCartItemsId } from "../src/saved-cart-items.ts";
import {
  mutateShippingAddressBook,
  readShippingAddressBook,
} from "../src/shopper-shipping-address-book.ts";
import { saveProductList, exportSavedProductLists } from "../src/shopper-product-lists.ts";
import { shopperListsKey } from "../src/shopper-product-lists.ts";
import { clearShopperSavedData, previewShopperSavedDataClear } from "../src/shopper-data-clear.ts";
import "./checkout-fixture.ts";

const allow = async () => true;
const deny = async () => false;

it("clears only authorized current saved data and rejects stale requests", async () => {
  const subject = { store: "clear-store", owner: "shopper-a", requestId: randomUUID() };
  const otherListId = randomUUID();
  const addressId = randomUUID();
  const other = shopperListsKey(subject.store, "shopper-b");
  const lists = shopperListsKey(subject.store, subject.owner);
  const saved = savedCartItemsId(subject.store, subject.owner);
  const book = cartId(subject.store, subject.owner);
  await commitDocument("shopper_product_lists", lists, {
    ownerKey: lists,
    lists: [{ id: randomUUID(), name: "List", productIds: [] }],
    published: false,
  });
  await commitDocument("shopper_product_lists", other, {
    ownerKey: other,
    lists: [{ id: otherListId, name: "Other", productIds: [] }],
    published: false,
  });
  await commitDocument("saved_cart_items", saved, {
    ownerKey: saved,
    saved: { entries: [{ variantId: "v", productId: "p", quantity: 1 }] },
    published: false,
  });
  await commitDocument("shopper_shipping_address_book", book, {
    book: {
      addresses: [
        {
          id: addressId,
          address: {
            firstName: "Test",
            lastName: "Shopper",
            address1: "1 Street",
            city: "Private",
            country: "GB",
          },
        },
      ],
      defaultId: addressId,
    },
    published: false,
  });
  await expect(previewShopperSavedDataClear(subject, deny)).rejects.toThrow("did not authorize");
  const preview = await previewShopperSavedDataClear(subject, allow);
  expect(preview.counts).toEqual({ lists: 1, savedItems: 1, addresses: 1 });
  const input = { ...subject, previewToken: preview.previewToken };
  await expect(clearShopperSavedData(input, deny)).rejects.toThrow("did not authorize");
  await commitDocument("shopper_product_lists", lists, {
    ownerKey: lists,
    lists: [{ id: randomUUID(), name: "Changed", productIds: [] }],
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
    { id: otherListId, name: "Other", productIds: [] },
  ]);
  await expect(
    clearShopperSavedData({ ...subject, previewToken: fresh.previewToken }, allow),
  ).rejects.toThrow("changed");
});

it("binds previews to the request and serializes competing clears", async () => {
  const subject = { store: "clear-store", owner: "shopper-concurrent", requestId: randomUUID() };
  const id = shopperListsKey(subject.store, subject.owner);
  await commitDocument("shopper_product_lists", id, {
    ownerKey: id,
    lists: [{ id: randomUUID(), name: "Concurrent", productIds: [] }],
    published: false,
  });
  const preview = await previewShopperSavedDataClear(subject, allow);
  await expect(
    clearShopperSavedData(
      {
        ...subject,
        requestId: randomUUID(),
        previewToken: preview.previewToken,
      },
      allow,
    ),
  ).rejects.toThrow("changed");
  const input = { ...subject, previewToken: preview.previewToken };
  const outcomes = await Promise.allSettled([
    clearShopperSavedData(input, allow),
    clearShopperSavedData(input, allow),
  ]);
  expect(outcomes.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
  expect(outcomes.filter(({ status }) => status === "rejected")).toHaveLength(1);
  const empty = await previewShopperSavedDataClear(subject, allow);
  expect(
    await clearShopperSavedData({ ...subject, previewToken: empty.previewToken }, allow),
  ).toEqual({ counts: { lists: 0, savedItems: 0, addresses: 0 } });
});

it("clears data created through the shopper storage functions", async () => {
  const subject = { store: "real-store", owner: "real-shopper", requestId: randomUUID() };
  const book = { ...subject, readLegacy: async () => null };
  await saveProductList(subject.store, subject.owner, { name: "Favorites", productIds: [] });
  await mutateShippingAddressBook(book, {
    action: "save",
    makeDefault: true,
    address: {
      firstName: "Test",
      lastName: "Shopper",
      address1: "1 Test Street",
      city: "London",
      country: "GB",
    },
  });
  const preview = await previewShopperSavedDataClear(subject, allow);
  expect(preview.counts).toEqual({ lists: 1, savedItems: 0, addresses: 1 });
  await clearShopperSavedData({ ...subject, previewToken: preview.previewToken }, allow);
  expect(await exportSavedProductLists(subject.store, subject.owner)).toEqual([]);
  expect(await readShippingAddressBook(book)).toEqual({ addresses: [], defaultId: null });
});

it("rejects malformed data without clearing other records or stores", async () => {
  const subject = { store: "clear-store", owner: "shopper-invalid", requestId: randomUUID() };
  const listId = randomUUID();
  const otherListId = randomUUID();
  const lists = shopperListsKey(subject.store, subject.owner);
  const otherStore = shopperListsKey("other-store", subject.owner);
  await commitDocument("shopper_product_lists", lists, {
    ownerKey: lists,
    lists: [{ id: listId, name: "Keep until valid", productIds: [] }],
    published: false,
  });
  await commitDocument("shopper_product_lists", otherStore, {
    ownerKey: otherStore,
    lists: [{ id: otherListId, name: "Other store", productIds: [] }],
    published: false,
  });
  const saved = savedCartItemsId(subject.store, subject.owner);
  await commitDocument("saved_cart_items", saved, {
    ownerKey: saved,
    saved: { entries: "invalid" },
    published: false,
  });
  await expect(previewShopperSavedDataClear(subject, allow)).rejects.toThrow();
  const storage = await getStorage();
  expect((await storage.getDocument("shopper_product_lists", lists))?.doc.lists).toEqual([
    { id: listId, name: "Keep until valid", productIds: [] },
  ]);
  expect((await storage.getDocument("shopper_product_lists", otherStore))?.doc.lists).toEqual([
    { id: otherListId, name: "Other store", productIds: [] },
  ]);
});
