import { createHash } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import { getCheckoutStorage } from "./checkout-store.ts";
import {
  savedCartItemsCollection,
  shopperProductListsCollection,
  shopperShippingAddressBookCollection,
} from "./collections/index.ts";
import { cartId } from "./cart-store.ts";
import { savedCartItemsId } from "./saved-cart-items.ts";
import { shopperListsKey } from "./shopper-product-lists.ts";

const subjectSchema = z.strictObject({
  store: z.string().min(1).max(200),
  owner: z.string().min(1).max(500),
  requestId: z.uuid(),
});
export type ShopperSavedDataClearSubject = z.infer<typeof subjectSchema>;
export type ShopperSavedDataClearAuthorization = (
  input: ShopperSavedDataClearSubject & {
    action: "preview" | "clear";
  },
) => Promise<boolean>;

const context = systemContext("clear authorized shopper saved data");
const countsSchema = z.object({
  lists: z.array(z.unknown()),
  saved: z.object({ entries: z.array(z.unknown()) }),
  book: z.object({ addresses: z.array(z.unknown()), defaultId: z.string().nullable() }),
});

async function processSavedData(
  input: ShopperSavedDataClearSubject,
  authorize: ShopperSavedDataClearAuthorization,
  previewToken?: string,
) {
  const subject = subjectSchema.parse(input);
  const storage = await getCheckoutStorage();
  return storage.transaction(async (tx) => {
    if (!tx.lockCollection) {
      throw new CmsError("Shopper data clearing requires locks.", "NOT_CONFIGURED");
    }
    const targets = [
      {
        collection: shopperProductListsCollection.name,
        id: shopperListsKey(subject.store, subject.owner),
        field: "lists" as const,
        empty: [],
      },
      {
        collection: savedCartItemsCollection.name,
        id: savedCartItemsId(subject.store, subject.owner),
        field: "saved" as const,
        empty: { entries: [] },
      },
      {
        collection: shopperShippingAddressBookCollection.name,
        id: cartId(subject.store, subject.owner),
        field: "book" as const,
        empty: { addresses: [], defaultId: null },
      },
    ].sort((a, b) => a.collection.localeCompare(b.collection));
    for (const target of targets) {
      await tx.lockCollection(target.collection);
    }
    if ((await authorize({ ...subject, action: previewToken ? "clear" : "preview" })) !== true) {
      throw new CmsError("The host did not authorize this shopper data request.", "FORBIDDEN");
    }
    const plan = [];
    const counts = { lists: 0, savedItems: 0, addresses: 0 };
    for (const target of targets) {
      const row = await tx.getDocument(target.collection, target.id);
      if (!row) {
        plan.push({ ...target, revision: 0, fingerprint: "", changed: false });
        continue;
      }
      if (
        row.deletedAt ||
        row.doc.published === true ||
        (target.field !== "book" && row.doc.ownerKey !== target.id)
      ) {
        throw new CmsError("Shopper saved data requires reconciliation.", "CONFLICT");
      }
      const revision = z.int().positive().parse(row.doc._revision);
      let changed: boolean;
      if (target.field === "lists") {
        const lists = countsSchema.shape.lists.parse(row.doc.lists);
        counts.lists = lists.length;
        changed = lists.length > 0;
      } else if (target.field === "saved") {
        const saved = countsSchema.shape.saved.parse(row.doc.saved);
        counts.savedItems = saved.entries.length;
        changed = saved.entries.length > 0;
      } else {
        const book = countsSchema.shape.book.parse(row.doc.book);
        counts.addresses = book.addresses.length;
        changed = book.addresses.length > 0 || book.defaultId !== null;
      }
      const fingerprint = createHash("sha256").update(JSON.stringify(row.doc)).digest("hex");
      plan.push({ ...target, revision, fingerprint, changed });
    }
    const token = createHash("sha256")
      .update(
        JSON.stringify([
          subject,
          plan.map(({ collection, id, revision, fingerprint }) => [
            collection,
            id,
            revision,
            fingerprint,
          ]),
        ]),
      )
      .digest("hex");
    if (!previewToken) {
      return { counts, previewToken: token };
    }
    if (previewToken !== token) {
      throw new CmsError("Shopper saved data changed. Preview again.", "CONFLICT");
    }
    for (const item of plan) {
      if (!item.changed) {
        continue;
      }
      await commitDocument(
        item.collection,
        item.id,
        {
          ...(item.field === "book" ? null : { ownerKey: item.id }),
          [item.field]: item.empty,
          published: false,
        },
        {
          ctx: context,
          actor: "tancommerce-shopper-data-clear",
          expectedRevision: item.revision,
          expectedPendingVersion: 0,
          summary: "Clear authorized shopper saved data.",
        },
      );
    }
    return { counts };
  });
}

/** Server-only. The host must verify identity, scope and retention obligations. */
export async function previewShopperSavedDataClear(
  input: ShopperSavedDataClearSubject,
  authorize: ShopperSavedDataClearAuthorization,
) {
  const result = await processSavedData(input, authorize);
  if (!result.previewToken) {
    throw new CmsError("Shopper data preview is unavailable.", "INTERNAL");
  }
  return { counts: result.counts, previewToken: result.previewToken };
}

/** Clear current saved data after a fresh host authorization and preview. */
export function clearShopperSavedData(
  input: ShopperSavedDataClearSubject & { previewToken: string },
  authorize: ShopperSavedDataClearAuthorization,
) {
  const { previewToken, ...subject } = input;
  z.hash("sha256").parse(previewToken);
  return processSavedData(subject, authorize, previewToken);
}
