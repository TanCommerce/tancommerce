import { createHash, randomUUID } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import { getCheckoutStorage } from "./checkout-store.ts";
import { productCollection, shopperProductListsCollection } from "./collections/index.ts";
import { variationTermIdsSchema } from "./variation-selection-schema.ts";

const productId = z.string().min(1).max(200);
function selectionKey(terms: Array<string>) {
  return JSON.stringify([...terms].sort());
}
const selectionsSchema = z
  .array(
    z.strictObject({
      productId,
      attributeTermIds: variationTermIdsSchema,
    }),
  )
  .max(100)
  .refine(
    (items) =>
      new Set(
        items.map(({ productId, attributeTermIds }) =>
          JSON.stringify([productId, [...attributeTermIds].sort()]),
        ),
      ).size === items.length,
  );
const listSchema = z.strictObject({
  id: z.uuid(),
  name: z.string().trim().min(1).max(100),
  productIds: z
    .array(productId)
    .max(100)
    .refine((ids) => new Set(ids).size === ids.length),
  selections: selectionsSchema.optional(),
});
export const shopperProductListsSchema = z.array(listSchema).max(20);
export const saveProductListSchema = z.strictObject({
  id: z.uuid().optional(),
  name: z.string().trim().min(1).max(100),
  productIds: z
    .array(productId)
    .max(100)
    .refine((ids) => new Set(ids).size === ids.length),
  selections: selectionsSchema.optional(),
});
const context = systemContext("manage private shopper product lists");

export function shopperListsKey(storeId: string, owner: string) {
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
  const parsed = shopperProductListsSchema.safeParse(record.doc.lists);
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
  return storage.transaction(
    async (tx) => (await readLists(tx, shopperListsKey(storeId, owner))).lists,
  );
}

/** Read only currently visible products from the signed-in shopper's saved lists. */
export async function listSavedProducts(storeId: string, owner: string) {
  const storage = await getCheckoutStorage();
  return storage.transaction(async (tx) => {
    const { lists } = await readLists(tx, shopperListsKey(storeId, owner));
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
      ...(list.selections
        ? { selections: list.selections.filter(({ productId }) => visible.get(productId)) }
        : null),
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
  if (data.selections?.some(({ productId }) => !data.productIds.includes(productId))) {
    throw new CmsError("A selection is not in this list.", "CONFLICT");
  }
  if (data.selections?.length) {
    const { resolveCatalogVariation } = await import("./catalog.ts");
    for (const selection of data.selections) {
      if (!(await resolveCatalogVariation(selection.productId, selection.attributeTermIds))) {
        throw new CmsError("This variation is unavailable.", "CONFLICT");
      }
    }
  }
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
    const selections =
      data.selections ??
      (index >= 0
        ? lists[index].selections?.filter(({ productId }) => data.productIds.includes(productId))
        : undefined);
    const list = {
      id: data.id ?? randomUUID(),
      name: data.name,
      productIds: data.productIds,
      ...(selections ? { selections } : null),
    };
    if (index < 0) {
      lists.push(list);
    } else {
      lists[index] = list;
    }
    return { lists, result: list };
  });
}

/** Update one saved variation without replacing other products or selections. */
export async function setSavedProductSelection(
  storeId: string,
  owner: string,
  listId: string,
  productId: string,
  attributeTermIds: Array<string> | null,
  remove = false,
) {
  if (attributeTermIds && !remove) {
    const { resolveCatalogVariation } = await import("./catalog.ts");
    if (!(await resolveCatalogVariation(productId, attributeTermIds))) {
      throw new CmsError("This variation is unavailable.", "CONFLICT");
    }
  }
  return mutateLists(storeId, owner, async (tx, lists) => {
    const list = lists.find(({ id }) => id === listId);
    if (!list?.productIds.includes(productId) || !(await visibleProduct(tx, productId))) {
      throw new CmsError("Saved product is unavailable.", "NOT_FOUND");
    }
    const matches = (entry: { productId: string; attributeTermIds: Array<string> }) =>
      entry.productId === productId &&
      (!attributeTermIds ||
        selectionKey(entry.attributeTermIds) === selectionKey(attributeTermIds));
    const selections = (list.selections ?? []).filter(
      (entry) => !matches(entry) || (!remove && attributeTermIds !== null),
    );
    if (attributeTermIds && !remove && !selections.some(matches)) {
      if (selections.length >= 100) {
        throw new CmsError("Saved variation limit reached.", "CONFLICT");
      }
      selections.push({ productId, attributeTermIds });
    }
    list.selections = selections;
    return { lists, result: { updated: true as const } };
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
    lists: z.infer<typeof shopperProductListsSchema>,
  ) => Promise<{ lists: z.infer<typeof shopperProductListsSchema>; result: T }>,
): Promise<T> {
  const storage = await getCheckoutStorage();
  const key = shopperListsKey(storeId, owner);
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
