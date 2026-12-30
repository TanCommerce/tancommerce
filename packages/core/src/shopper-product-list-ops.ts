import { CmsError, defineOp } from "@tanstack/cms-core";
import { z } from "zod";
import { requireAccountShopper } from "./shopper-account.ts";
import {
  deleteProductList,
  listSavedProducts,
  renameProductList,
  saveProductList,
  saveProductListSchema,
  savedProductMoveCommit,
  setSavedProductSelection,
} from "./shopper-product-lists.ts";
import type { ResolveCartOwner, TanCommerceOptions } from "./types.ts";
import { variationTermIdsSchema } from "./variation-selection-schema.ts";

export function shopperProductListOps(
  storeId: string,
  resolveOwner: ResolveCartOwner,
  resolveKind: TanCommerceOptions["resolveShopperKind"],
  extensions?: TanCommerceOptions["validationExtensions"],
  pricingExtensions?: TanCommerceOptions["itemPricingExtensions"],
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
        const list = lists.find(
          (list) => list.id === listId && list.productIds.includes(productId),
        );
        if (!list) {
          throw new CmsError("Saved product is unavailable.", "NOT_FOUND");
        }
        const savedSelections =
          list.selections?.filter((entry) => entry.productId === productId) ?? [];
        if (!attributeTermIds && savedSelections.length > 1) {
          throw new CmsError("Choose a saved variation.", "CONFLICT", {
            reason: "SAVED_PRODUCT_SELECTION_REQUIRED",
          });
        }
        attributeTermIds ??= savedSelections[0]?.attributeTermIds;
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
            pricingExtensions,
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
          pricingExtensions,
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
        return addSimpleProductsCartItems(
          storeId,
          owner,
          selections,
          request,
          extensions,
          pricingExtensions,
        );
      },
    }),
    defineOp({
      name: "tancommerceAddSavedSelectionsToCart",
      method: "POST",
      access: "public",
      description: "Add selected saved products and variations in one cart update.",
      input: z.strictObject({
        listId: z.uuid(),
        move: z.boolean().optional(),
        selections: z
          .array(
            z.strictObject({
              productId: z.string().min(1).max(200),
              attributeTermIds: variationTermIdsSchema.optional(),
            }),
          )
          .min(1)
          .max(100)
          .refine(
            (items) => new Set(items.map(({ productId }) => productId)).size === items.length,
          ),
      }),
      async run({ listId, selections, move }, context) {
        const { owner, request } = await requireAccountShopper(context, resolveOwner, resolveKind);
        const lists = await listSavedProducts(storeId, owner);
        const list = lists.find(({ id }) => id === listId);
        if (!list || !selections.every(({ productId }) => list.productIds.includes(productId))) {
          throw new CmsError("Saved products are unavailable.", "NOT_FOUND");
        }
        const { readCatalogProduct, resolveCatalogVariation } = await import("./catalog.ts");
        const resolved: Array<{
          productId: string;
          variantId: string;
          selectionTerms?: Array<string>;
        }> = [];
        for (let offset = 0; offset < selections.length; offset += 8) {
          const batch = await Promise.all(
            selections.slice(offset, offset + 8).map(async (selection) => {
              const product = await readCatalogProduct(selection.productId);
              const saved =
                list.selections?.filter((entry) => entry.productId === selection.productId) ?? [];
              if (!selection.attributeTermIds && saved.length > 1) {
                throw new CmsError("Choose a saved variation.", "CONFLICT", {
                  reason: "SAVED_PRODUCT_SELECTION_REQUIRED",
                });
              }
              const terms = selection.attributeTermIds ?? saved[0]?.attributeTermIds;
              if (product?.productType === "variable" && terms) {
                const variant = await resolveCatalogVariation(product.id, terms);
                if (variant) {
                  return { productId: product.id, variantId: variant.id, selectionTerms: terms };
                }
              } else if (
                product?.productType === "simple" &&
                product.variants.length === 1 &&
                !terms
              ) {
                return { productId: product.id, variantId: product.variants[0].id };
              }
              throw new CmsError(
                "Select available product options before adding to the cart.",
                "CONFLICT",
                {
                  reason: "SAVED_PRODUCT_SELECTION_REQUIRED",
                },
              );
            }),
          );
          resolved.push(...batch);
        }
        const { addSelectedProductsCartItems } = await import("./cart-store.ts");
        return addSelectedProductsCartItems(
          storeId,
          owner,
          resolved,
          request,
          extensions,
          pricingExtensions,
          move
            ? savedProductMoveCommit(
                listId,
                storeId,
                owner,
                list,
                selections.map((entry) => ({
                  ...entry,
                  attributeTermIds:
                    entry.attributeTermIds ??
                    list.selections?.find((saved) => saved.productId === entry.productId)
                      ?.attributeTermIds,
                })),
              )
            : undefined,
        );
      },
    }),
    defineOp({
      name: "tancommerceSetMySavedProductSelection",
      method: "POST",
      access: "public",
      description: "Save or clear the selected variation for an owned list product.",
      input: z.strictObject({
        listId: z.uuid(),
        productId: z.string().min(1).max(200),
        attributeTermIds: variationTermIdsSchema.nullable(),
        remove: z.boolean().optional(),
      }),
      async run({ listId, productId, attributeTermIds, remove }, context) {
        const { owner } = await requireAccountShopper(context, resolveOwner, resolveKind);
        return setSavedProductSelection(
          storeId,
          owner,
          listId,
          productId,
          attributeTermIds,
          remove,
        );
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
