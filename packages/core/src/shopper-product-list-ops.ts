import { CmsError, defineOp } from "@tanstack/cms-core";
import { z } from "zod";
import { requireAccountShopper } from "./shopper-account.ts";
import {
  deleteProductList,
  listSavedProducts,
  renameProductList,
  saveProductList,
  saveProductListSchema,
} from "./shopper-product-lists.ts";
import type { ResolveCartOwner, TanCommerceOptions } from "./types.ts";
import { variationTermIdsSchema } from "./variation-selection-schema.ts";

export function shopperProductListOps(
  storeId: string,
  resolveOwner: ResolveCartOwner,
  resolveKind: TanCommerceOptions["resolveShopperKind"],
  extensions?: TanCommerceOptions["validationExtensions"],
) {
  return [
    defineOp({
      name: "tancommerceGetMyProductLists",
      method: "GET",
      access: "public",
      description: "Read the signed-in shopper's saved product lists.",
      input: z.strictObject({}),
      async run(_input, context) {
        const { owner } = await requireAccountShopper(context, resolveOwner, resolveKind);
        return listSavedProducts(storeId, owner);
      },
    }),
    defineOp({
      name: "tancommerceSaveMyProductList",
      method: "POST",
      access: "public",
      description: "Create or replace a list owned by the signed-in shopper.",
      input: saveProductListSchema,
      async run(input, context) {
        const { owner } = await requireAccountShopper(context, resolveOwner, resolveKind);
        return saveProductList(storeId, owner, input);
      },
    }),
    defineOp({
      name: "tancommerceAddSavedProductToCart",
      method: "POST",
      access: "public",
      description: "Add a saved product or a selected variation to the signed-in shopper's cart.",
      input: z.strictObject({
        listId: z.uuid(),
        productId: z.string().min(1).max(200),
        attributeTermIds: variationTermIdsSchema.optional(),
      }),
      async run({ listId, productId, attributeTermIds }, context) {
        const { owner, request } = await requireAccountShopper(context, resolveOwner, resolveKind);
        const lists = await listSavedProducts(storeId, owner);
        if (!lists.some((list) => list.id === listId && list.productIds.includes(productId))) {
          throw new CmsError("Saved product is unavailable.", "NOT_FOUND");
        }
        const { readCatalogProduct } = await import("./catalog.ts");
        const product = await readCatalogProduct(productId);
        if (product?.productType === "variable" && attributeTermIds) {
          const { addSelectedProductCartItem } = await import("./cart-store.ts");
          return addSelectedProductCartItem(
            storeId,
            owner,
            productId,
            attributeTermIds,
            request,
            extensions,
          );
        }
        if (!product || product.productType !== "simple" || product.variants.length !== 1) {
          throw new CmsError("Select this product on its product page.", "CONFLICT", {
            reason: "SAVED_PRODUCT_SELECTION_REQUIRED",
          });
        }
        if (attributeTermIds) {
          throw new CmsError("This product does not accept variation choices.", "CONFLICT");
        }
        const { addSimpleProductCartItem } = await import("./cart-store.ts");
        return addSimpleProductCartItem(
          storeId,
          owner,
          productId,
          product.variants[0].id,
          request,
          extensions,
        );
      },
    }),
    defineOp({
      name: "tancommerceAddSavedProductsToCart",
      method: "POST",
      access: "public",
      description: "Add one of each selected saved simple product in a single cart update.",
      input: z.strictObject({
        listId: z.uuid(),
        productIds: z
          .array(z.string().min(1).max(200))
          .min(1)
          .max(100)
          .refine((ids) => new Set(ids).size === ids.length),
      }),
      async run({ listId, productIds }, context) {
        const { owner, request } = await requireAccountShopper(context, resolveOwner, resolveKind);
        const lists = await listSavedProducts(storeId, owner);
        const list = lists.find(({ id }) => id === listId);
        if (!list || !productIds.every((id) => list.productIds.includes(id))) {
          throw new CmsError("Saved products are unavailable.", "NOT_FOUND");
        }
        const { readCatalogProduct } = await import("./catalog.ts");
        const selections: Array<{ productId: string; variantId: string }> = [];
        for (let offset = 0; offset < productIds.length; offset += 8) {
          const products = await Promise.all(
            productIds.slice(offset, offset + 8).map((id) => readCatalogProduct(id)),
          );
          for (const product of products) {
            if (!product || product.productType !== "simple" || product.variants.length !== 1) {
              throw new CmsError("Select products requiring options individually.", "CONFLICT", {
                reason: "SAVED_PRODUCT_SELECTION_REQUIRED",
              });
            }
            selections.push({ productId: product.id, variantId: product.variants[0].id });
          }
        }
        const { addSimpleProductsCartItems } = await import("./cart-store.ts");
        return addSimpleProductsCartItems(storeId, owner, selections, request, extensions);
      },
    }),
    defineOp({
      name: "tancommerceRenameMyProductList",
      method: "POST",
      access: "public",
      description: "Rename a list owned by the signed-in shopper.",
      input: z.strictObject({ id: z.uuid(), name: saveProductListSchema.shape.name }),
      async run({ id, name }, context) {
        const { owner } = await requireAccountShopper(context, resolveOwner, resolveKind);
        return renameProductList(storeId, owner, id, name);
      },
    }),
    defineOp({
      name: "tancommerceDeleteMyProductList",
      method: "POST",
      access: "public",
      description: "Delete a list owned by the signed-in shopper.",
      input: z.strictObject({ id: z.uuid() }),
      async run({ id }, context) {
        const { owner } = await requireAccountShopper(context, resolveOwner, resolveKind);
        return deleteProductList(storeId, owner, id);
      },
    }),
  ] as const;
}
