import { z } from "zod";

const guestListSchema = z.strictObject({
  id: z.uuid(),
  name: z.string().trim().min(1).max(100),
  productIds: z
    .array(z.string().min(1).max(200))
    .max(100)
    .refine((ids) => new Set(ids).size === ids.length),
});
const guestListsSchema = z
  .array(guestListSchema)
  .max(20)
  .refine((lists) => new Set(lists.map(({ id }) => id)).size === lists.length);
export type GuestProductList = z.infer<typeof guestListSchema>;
const storageKey = "tancommerce-guest-product-lists";
const changeEvent = "tancommerce-guest-lists-changed";

export function guestProductListsSnapshot() {
  try {
    return window.localStorage.getItem(storageKey);
  } catch {
    return null;
  }
}

export function subscribeGuestProductLists(listener: () => void) {
  window.addEventListener("storage", listener);
  window.addEventListener(changeEvent, listener);
  return () => {
    window.removeEventListener("storage", listener);
    window.removeEventListener(changeEvent, listener);
  };
}

/** Read browser-local lists. Invalid data is never submitted to the account API. */
export function parseGuestProductLists(raw: string | null) {
  try {
    return guestListsSchema.parse(raw ? JSON.parse(raw) : []);
  } catch {
    return [];
  }
}

export function readGuestProductLists() {
  return parseGuestProductLists(guestProductListsSnapshot());
}

/** Report storage failures so the UI can avoid claiming a list was saved. */
export function writeGuestProductLists(lists: Array<GuestProductList>) {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(guestListsSchema.parse(lists)));
    window.dispatchEvent(new Event(changeEvent));
    return true;
  } catch {
    return false;
  }
}
