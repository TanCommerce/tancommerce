import { defineOp } from "@tanstack/cms-core";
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

export function shopperProductListOps(
  storeId: string,
  resolveOwner: ResolveCartOwner,
  resolveKind: TanCommerceOptions["resolveShopperKind"],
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
