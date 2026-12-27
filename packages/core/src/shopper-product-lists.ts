import { createHash, randomUUID } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import { getCheckoutStorage } from "./checkout-store.ts";
import { productCollection, shopperProductListsCollection } from "./collections/index.ts";

const productId = z.string().min(1).max(200);
const listSchema = z.strictObject({
  id: z.uuid(),
  name: z.string().trim().min(1).max(100),
  productIds: z
    .array(productId)
    .max(100)
    .refine((ids) => new Set(ids).size === ids.length),
});
const listsSchema = z.array(listSchema).max(20);
export const saveProductListSchema = z.strictObject({
  id: z.uuid().optional(),
  name: z.string().trim().min(1).max(100),
  productIds: z
    .array(productId)
    .max(100)
    .refine((ids) => new Set(ids).size === ids.length),
});
const context = systemContext("manage private shopper product lists");

function ownerKey(storeId: string, owner: string) {
  return (
    "shopper-lists-" +
    createHash("sha256")
      .update(JSON.stringify([storeId, owner]))
      .digest("hex")
  );
}

type Transaction = Parameters<
  Parameters<Awaited<ReturnType<typeof getCheckoutStorage>>["transaction"]>[0]
>[0];

async function readLists(tx: Transaction, key: string) {
  const record = await tx.getDocument(shopperProductListsCollection.name, key);
  if (!record || record.deletedAt) {
    return { record: null, lists: [] };
  }
  const parsed = listsSchema.safeParse(record.doc.lists);
  if (!parsed.success || record.doc.ownerKey !== key) {
    throw new CmsError("Saved product lists are unavailable.", "INTERNAL");
  }
  return { record, lists: parsed.data };
}

async function visibleProduct(tx: Transaction, id: string) {
  const product = await tx.getDocument(productCollection.name, id);
  const visibility = product?.doc.catalogVisibility;
  return Boolean(
    product &&
    !product.deletedAt &&
    product.doc.published === true &&
    (visibility === undefined ||
      visibility === null ||
      visibility === "" ||
      visibility === "visible" ||
      visibility === "catalog" ||
      visibility === "search"),
  );
}

/** Export the shopper's saved identifiers, including products since unpublished. */
export async function exportSavedProductLists(storeId: string, owner: string) {
  const storage = await getCheckoutStorage();
  return storage.transaction(async (tx) => (await readLists(tx, ownerKey(storeId, owner))).lists);
}

/** Read only currently visible products from the signed-in shopper's saved lists. */
export async function listSavedProducts(storeId: string, owner: string) {
  const storage = await getCheckoutStorage();
  return storage.transaction(async (tx) => {
    const { lists } = await readLists(tx, ownerKey(storeId, owner));
    const visible = new Map<string, boolean>();
    for (const list of lists) {
      for (const id of list.productIds) {
        if (!visible.has(id)) {
          visible.set(id, await visibleProduct(tx, id));
        }
      }
    }
    return lists.map((list) => ({
      ...list,
      productIds: list.productIds.filter((id) => visible.get(id)),
    }));
  });
}

/** Replace one list under a collection lock. Clients cannot choose a new list identity. */
export async function saveProductList(
  storeId: string,
  owner: string,
  input: z.infer<typeof saveProductListSchema>,
) {
  const data = saveProductListSchema.parse(input);
  return mutateLists(storeId, owner, async (tx, lists) => {
    const index = data.id ? lists.findIndex(({ id }) => id === data.id) : -1;
    if (data.id && index < 0) {
      throw new CmsError("Saved product list is unavailable.", "NOT_FOUND");
    }
    if (!data.id && lists.length >= 20) {
      throw new CmsError("Saved product list limit reached.", "CONFLICT");
    }
    for (const id of data.productIds) {
      if (!(await visibleProduct(tx, id))) {
        throw new CmsError("A product is unavailable.", "NOT_FOUND");
      }
    }
    const list = { id: data.id ?? randomUUID(), name: data.name, productIds: data.productIds };
    if (index < 0) {
      lists.push(list);
    } else {
      lists[index] = list;
    }
    return { lists, result: list };
  });
}

export async function deleteProductList(storeId: string, owner: string, id: string) {
  return mutateLists(storeId, owner, async (_tx, lists) => {
    if (!lists.some((list) => list.id === id)) {
      throw new CmsError("Saved product list is unavailable.", "NOT_FOUND");
    }
    return { lists: lists.filter((list) => list.id !== id), result: { deleted: true } };
  });
}

/** Rename a list without replacing its products or revalidating their visibility. */
export async function renameProductList(storeId: string, owner: string, id: string, name: string) {
  const normalizedName = saveProductListSchema.shape.name.parse(name);
  return mutateLists(storeId, owner, async (_tx, lists) => {
    const list = lists.find((entry) => entry.id === id);
    if (!list) {
      throw new CmsError("Saved product list is unavailable.", "NOT_FOUND");
    }
    list.name = normalizedName;
    return { lists, result: { renamed: true } };
  });
}

async function mutateLists<T>(
  storeId: string,
  owner: string,
  change: (
    tx: Transaction,
    lists: z.infer<typeof listsSchema>,
  ) => Promise<{ lists: z.infer<typeof listsSchema>; result: T }>,
): Promise<T> {
  const storage = await getCheckoutStorage();
  const key = ownerKey(storeId, owner);
  return storage.transaction(async (tx) => {
    if (!tx.lockCollection) {
      throw new CmsError("Saved product lists require collection locking.", "NOT_CONFIGURED");
    }
    await tx.lockCollection(shopperProductListsCollection.name);
    const { record, lists } = await readLists(tx, key);
    const updated = await change(tx, lists);
    const revision =
      z
        .object({ _revision: z.int().nonnegative().optional() })
        .passthrough()
        .parse(record?.doc ?? {})._revision ?? 0;
    await commitDocument(
      shopperProductListsCollection.name,
      key,
      {
        ownerKey: key,
        lists: updated.lists,
        published: false,
      },
      {
        ctx: context,
        actor: "tancommerce-shopper-product-lists",
        expectedRevision: revision,
        expectedPendingVersion: 0,
      },
    );
    return updated.result;
  });
}
