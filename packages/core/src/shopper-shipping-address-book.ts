import { randomUUID } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { commitDocument, getAs, isCmsError, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import { cartId } from "./cart-store.ts";
import { shopperShippingAddressBookCollection } from "./collections/index.ts";
import { MAX_SAVED_SHIPPING_ADDRESSES, savedShippingAddressBookSchema } from "./shopper-address.ts";
import type { ShopperAddress } from "./types.ts";

type Book = z.infer<typeof savedShippingAddressBookSchema>;
type BookInput = {
  store: string;
  owner: string;
  readLegacy: () => Promise<ShopperAddress | null>;
};
export type ShippingAddressMutation =
  | { action: "save"; id?: string; address: ShopperAddress; makeDefault: boolean }
  | { action: "delete"; id: string }
  | { action: "default"; id: string | null }
  | { action: "legacy-save"; address: ShopperAddress | null };

const context = systemContext("Read and update the verified shopper's shipping address book");
const collection = shopperShippingAddressBookCollection.name;
const legacyId = "00000000-0000-4000-8000-000000000001";

async function read(input: BookInput, id: string): Promise<{ book: Book; revision: number }> {
  const row = await getAs(context, { collection, id, populate: false, staged: false });
  if (row) {
    const book = savedShippingAddressBookSchema.safeParse(row.doc.book);
    const revision = z.int().positive().safeParse(row.doc._revision);
    if (!book.success || !revision.success) {
      throw new CmsError("The saved shipping addresses are unavailable.", "INTERNAL");
    }
    return { book: book.data, revision: revision.data };
  }
  const legacy = await input.readLegacy();
  return {
    book: legacy
      ? { addresses: [{ id: legacyId, address: legacy }], defaultId: legacyId }
      : { addresses: [], defaultId: null },
    revision: 0,
  };
}

export async function readShippingAddressBook(input: BookInput) {
  return (await read(input, cartId(input.store, input.owner))).book;
}

function changeBook(book: Book, mutation: ShippingAddressMutation, newId: string): Book {
  if (mutation.action === "legacy-save") {
    return mutation.address
      ? changeBook(
          book,
          {
            action: "save",
            id: book.defaultId ?? undefined,
            address: mutation.address,
            makeDefault: true,
          },
          newId,
        )
      : book.defaultId
        ? changeBook(book, { action: "delete", id: book.defaultId }, newId)
        : book;
  }
  const index = book.addresses.findIndex(({ id }) => id === mutation.id);
  if (mutation.id && index < 0) {
    throw new CmsError("Saved shipping address not found.", "NOT_FOUND");
  }
  if (mutation.action === "default") {
    return { ...book, defaultId: mutation.id };
  }
  if (mutation.action === "delete") {
    return {
      addresses: book.addresses.filter(({ id }) => id !== mutation.id),
      defaultId: book.defaultId === mutation.id ? null : book.defaultId,
    };
  }
  if (index < 0 && book.addresses.length >= MAX_SAVED_SHIPPING_ADDRESSES) {
    throw new CmsError(
      `You can save up to ${MAX_SAVED_SHIPPING_ADDRESSES} shipping addresses.`,
      "CONFLICT",
    );
  }
  const id = mutation.id ?? newId;
  const entry = { id, address: mutation.address };
  const addresses = [...book.addresses];
  if (index < 0) {
    addresses.push(entry);
  } else {
    addresses[index] = entry;
  }
  return { addresses, defaultId: mutation.makeDefault ? id : book.defaultId };
}

export async function mutateShippingAddressBook(
  input: BookInput,
  mutation: ShippingAddressMutation,
) {
  const id = cartId(input.store, input.owner);
  const newId = randomUUID();
  for (let attempt = 0; attempt < 3; attempt++) {
    const previous = await read(input, id);
    const book = changeBook(previous.book, mutation, newId);
    try {
      await commitDocument(
        collection,
        id,
        { book, published: false },
        { ctx: context, expectedRevision: previous.revision, expectedPendingVersion: 0 },
      );
      return book;
    } catch (error) {
      if (!isCmsError(error) || error.code !== "CONFLICT") {
        throw error;
      }
    }
  }
  throw new CmsError("Saved shipping addresses changed. Retry the operation.", "CONFLICT");
}
