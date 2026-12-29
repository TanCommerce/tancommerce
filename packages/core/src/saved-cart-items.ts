import { createHash } from "node:crypto";
import { CmsError, defineOp } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import { cartCollection, savedCartItemsCollection } from "./collections/index.ts";
import { getCheckoutStorage } from "./checkout-store.ts";
import { cartId, loadCatalogSelection, readOwnedCart } from "./cart-store.ts";
import { itemConfigurationSchema, priceConfiguredItem } from "./item-pricing.ts";
import { requireAccountShopper } from "./shopper-account.ts";
import { validateCommerce } from "./validation.ts";
import { variationTermIdsSchema } from "./variation-selection-schema.ts";
import type { ResolveCartOwner, TanCommerceOptions } from "./types.ts";

const idSchema = z.string().min(1).max(200);
const entrySchema = z.strictObject({
  variantId: idSchema,
  productId: idSchema,
  quantity: z.int().positive().safe(),
  attributeTermIds: variationTermIdsSchema.optional(),
  configuration: itemConfigurationSchema.optional(),
});
const entriesSchema = z
  .array(entrySchema)
  .max(100)
  .refine((entries) => new Set(entries.map(({ variantId }) => variantId)).size === entries.length);
export const savedCartItemsSchema = z.object({ entries: entriesSchema });
const context = systemContext("manage account saved cart items");
const revisionSchema = z.int().nonnegative().safe();

export function savedCartItemsId(name: string, owner: string) {
  return (
    "saved-cart-" +
    createHash("sha256")
      .update(JSON.stringify([name, owner]))
      .digest("hex")
  );
}

function parseSaved(doc: unknown) {
  if (!doc) {
    return { entries: [], revision: 0 };
  }
  const parsed = z
    .object({ saved: savedCartItemsSchema, _revision: revisionSchema })
    .safeParse(doc);
  if (!parsed.success) {
    throw new CmsError("Saved cart items are unavailable.", "INTERNAL");
  }
  return { entries: parsed.data.saved.entries, revision: parsed.data._revision };
}

async function readSaved(name: string, owner: string) {
  const storage = await getCheckoutStorage();
  const row = await storage.getDocument(
    savedCartItemsCollection.name,
    savedCartItemsId(name, owner),
  );
  if (row?.deletedAt) {
    throw new CmsError("Saved cart items are unavailable.", "INTERNAL");
  }
  return parseSaved(row?.doc);
}

/** Move an entire cart line into the account's private saved items. */
async function changeSavedCartItem(
  name: string,
  owner: string,
  variantId: string,
  action: "save" | "restore" | "remove",
  request: Request,
  extensions?: TanCommerceOptions["validationExtensions"],
  pricingExtensions?: TanCommerceOptions["itemPricingExtensions"],
  bundleId?: string,
) {
  const storage = await getCheckoutStorage();
  const cart = await readOwnedCart(name, owner);
  const saved = await readSaved(name, owner);
  const cartItems = [...cart.items];
  const entries = [...saved.entries];
  const cartIndex = cartItems.findIndex((item) => item.variantId === variantId);
  const savedIndex = entries.findIndex((item) => item.variantId === variantId);
  if (action === "save") {
    const item = cartItems[cartIndex];
    if (!item) {
      throw new CmsError("Cart item is unavailable.", "NOT_FOUND");
    }
    if (bundleId && item.configuration?.[bundleId] !== undefined) {
      throw new CmsError("Save the complete bundle through its integration.", "CONFLICT");
    }
    const previous = entries[savedIndex];
    if (
      previous &&
      (JSON.stringify(previous.attributeTermIds ?? []) !==
        JSON.stringify(item.attributeTermIds ?? []) ||
        JSON.stringify(previous.configuration ?? {}) !== JSON.stringify(item.configuration ?? {}))
    ) {
      throw new CmsError("The saved variation has a different selection.", "CONFLICT");
    }
    const quantity = item.quantity + (previous?.quantity ?? 0);
    if (!Number.isSafeInteger(quantity) || (!previous && entries.length >= 100)) {
      throw new CmsError("Saved cart item limit reached.", "CONFLICT");
    }
    const entry = {
      variantId,
      productId: item.productId,
      quantity,
      ...(item.attributeTermIds ? { attributeTermIds: item.attributeTermIds } : null),
      ...(item.configuration ? { configuration: item.configuration } : null),
    };
    if (savedIndex < 0) {
      entries.push(entry);
    } else {
      entries[savedIndex] = entry;
    }
    cartItems.splice(cartIndex, 1);
  } else {
    const entry = entries[savedIndex];
    if (!entry) {
      throw new CmsError("Saved cart item is unavailable.", "NOT_FOUND");
    }
    if (action === "restore") {
      const existing = cartItems[cartIndex];
      if (
        existing &&
        (JSON.stringify(existing.attributeTermIds ?? []) !==
          JSON.stringify(entry.attributeTermIds ?? []) ||
          JSON.stringify(existing.configuration ?? {}) !==
            JSON.stringify(entry.configuration ?? {}))
      ) {
        throw new CmsError("The cart variation has a different selection.", "CONFLICT");
      }
      const quantity = entry.quantity + (existing?.quantity ?? 0);
      if (!Number.isSafeInteger(quantity)) {
        throw new CmsError("Invalid quantity.", "CONFLICT");
      }
      const selection = await loadCatalogSelection(variantId, quantity, {
        attributeTermIds: entry.attributeTermIds,
        requestedCurrency: cart.selectedCurrency,
      });
      if (
        selection.item.productId !== entry.productId ||
        cartItems.some((item) => item.currency !== selection.item.currency) ||
        (selection.soldIndividually &&
          cartItems
            .filter((item) => item.productId === entry.productId && item.variantId !== variantId)
            .reduce((total, item) => total + item.quantity, quantity) > 1)
      ) {
        throw new CmsError("This saved item cannot be combined with the cart.", "CONFLICT");
      }
      const priced = await priceConfiguredItem(
        selection.item,
        entry.configuration,
        pricingExtensions,
        undefined,
        owner,
      );
      if (cartIndex < 0) {
        cartItems.push(priced);
      } else {
        cartItems[cartIndex] = priced;
      }
      await validateCommerce(extensions, "cart", cartItems, request);
    }
    entries.splice(savedIndex, 1);
  }
  return storage.transaction(async (tx) => {
    if (!tx.lockCollection) {
      throw new CmsError("Saved items require collection locks.", "NOT_CONFIGURED");
    }
    await tx.lockCollection(cartCollection.name);
    await tx.lockCollection(savedCartItemsCollection.name);
    const cartKey = cartId(name, owner);
    const savedKey = savedCartItemsId(name, owner);
    const currentCart = await tx.getDocument(cartCollection.name, cartKey);
    const currentSaved = await tx.getDocument(savedCartItemsCollection.name, savedKey);
    if (
      (currentCart?.doc._revision ?? 0) !== cart.revision ||
      parseSaved(currentSaved?.doc).revision !== saved.revision ||
      currentCart?.deletedAt ||
      currentSaved?.deletedAt
    ) {
      throw new CmsError("The cart or saved items changed. Retry the operation.", "CONFLICT");
    }
    if (action !== "remove") {
      await commitDocument(
        cartCollection.name,
        cartKey,
        {
          items: cartItems,
          ...(cart.couponCodes.length
            ? { couponCode: cart.couponCodes[0], couponCodes: cart.couponCodes }
            : null),
          ...(cart.billingDestination ? { billingDestination: cart.billingDestination } : null),
          ...(cart.checkoutDestination ? { checkoutDestination: cart.checkoutDestination } : null),
          ...(cartItems.length && cart.shippingMethodId
            ? { shippingMethodId: cart.shippingMethodId }
            : null),
          ...(cart.selectedCurrency ? { selectedCurrency: cart.selectedCurrency } : null),
          published: false,
        },
        { ctx: context, expectedRevision: cart.revision, expectedPendingVersion: 0 },
      );
    }
    await commitDocument(
      savedCartItemsCollection.name,
      savedKey,
      {
        ownerKey: savedKey,
        saved: { entries },
        published: false,
      },
      { ctx: context, expectedRevision: saved.revision, expectedPendingVersion: 0 },
    );
    return { updated: true as const };
  });
}

export async function exportSavedCartItems(name: string, owner: string) {
  return (await readSaved(name, owner)).entries;
}

export function savedCartItemOps(
  name: string,
  resolveOwner: ResolveCartOwner,
  resolveKind: TanCommerceOptions["resolveShopperKind"],
  extensions?: TanCommerceOptions["validationExtensions"],
  pricingExtensions?: TanCommerceOptions["itemPricingExtensions"],
  bundleId?: string,
) {
  return [
    defineOp({
      name: "tancommerceGetSavedCartItems",
      method: "GET",
      access: "public",
      description: "Read the signed-in shopper's saved cart items.",
      input: z.strictObject({}),
      async run(_input, context) {
        const { owner } = await requireAccountShopper(context, resolveOwner, resolveKind);
        return exportSavedCartItems(name, owner);
      },
    }),
    ...savedCartItemMutations(
      name,
      resolveOwner,
      resolveKind,
      extensions,
      pricingExtensions,
      bundleId,
    ),
  ] as const;
}

function savedCartItemMutations(
  name: string,
  resolveOwner: ResolveCartOwner,
  resolveKind: TanCommerceOptions["resolveShopperKind"],
  extensions?: TanCommerceOptions["validationExtensions"],
  pricingExtensions?: TanCommerceOptions["itemPricingExtensions"],
  bundleId?: string,
) {
  const input = z.strictObject({ variantId: idSchema });
  async function change(
    action: "save" | "restore" | "remove",
    variantId: string,
    context: Parameters<typeof requireAccountShopper>[0],
  ) {
    const { owner, request } = await requireAccountShopper(context, resolveOwner, resolveKind);
    return changeSavedCartItem(
      name,
      owner,
      variantId,
      action,
      request,
      extensions,
      pricingExtensions,
      bundleId,
    );
  }
  return [
    defineOp({
      name: "tancommerceSaveCartItemForLater",
      method: "POST",
      access: "public",
      description: "Move an entire cart item to Saved for Later.",
      input,
      async run({ variantId }, context) {
        return change("save", variantId, context);
      },
    }),
    defineOp({
      name: "tancommerceRestoreSavedCartItem",
      method: "POST",
      access: "public",
      description: "Reprice and move a saved item into the cart.",
      input,
      async run({ variantId }, context) {
        return change("restore", variantId, context);
      },
    }),
    defineOp({
      name: "tancommerceRemoveSavedCartItem",
      method: "POST",
      access: "public",
      description: "Remove an account's saved cart item.",
      input,
      async run({ variantId }, context) {
        return change("remove", variantId, context);
      },
    }),
  ] as const;
}
