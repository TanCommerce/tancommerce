import { CmsError, defineOp } from "@tanstack/cms-core";
import { z } from "zod";
import { requireAccountShopper } from "./shopper-account.ts";
import { shopperAddressBookSchema } from "./shopper-address.ts";
import { exportSavedProductLists } from "./shopper-product-lists.ts";
import { exportShopperOrder, listShopperOrders } from "./shopper-order-history.ts";
import type { ResolveCartOwner, TanCommerceOptions } from "./types.ts";

const inputSchema = z.strictObject({
  cursor: z
    .string()
    .regex(/^checkout-[a-f0-9]{64}$/)
    .optional(),
  limit: z.int().min(1).max(25).default(25),
});

/** Account-scoped, paginated export of the commerce data currently supported. */
export function shopperPrivacyOps(
  name: string,
  resolveOwner: ResolveCartOwner,
  resolveKind: TanCommerceOptions["resolveShopperKind"],
  addressBook: TanCommerceOptions["shopperAddresses"],
) {
  return [
    defineOp({
      name: "tancommerceExportMyCommerceDataPage",
      method: "POST",
      access: "public",
      description: "Export a page of the signed-in shopper's supported commerce data.",
      input: inputSchema,
      async run(input, context) {
        const shopper = await requireAccountShopper(context, resolveOwner, resolveKind);
        const { cursor, limit } = inputSchema.parse(input);
        const page = await listShopperOrders(name, shopper.owner, { cursor, limit });
        const orders = [];
        let unsupportedOrders = 0;
        for (const item of page.items) {
          const result = await exportShopperOrder(name, shopper.owner, item.orderId);
          if (result.status === "exported") {
            orders.push(result.order);
          } else {
            unsupportedOrders++;
          }
        }
        let addresses:
          | { status: "not_configured" }
          | {
              status: "available";
              billing: z.infer<typeof shopperAddressBookSchema>["billing"];
              shipping: z.infer<typeof shopperAddressBookSchema>["shipping"];
            }
          | null = null;
        if (!cursor) {
          if (!addressBook) {
            addresses = { status: "not_configured" };
          } else {
            try {
              const data = shopperAddressBookSchema.parse(
                await addressBook.read({ request: shopper.request, owner: shopper.owner }),
              );
              addresses = { status: "available", ...data };
            } catch {
              throw new CmsError("Saved shopper addresses are unavailable.", "INTERNAL");
            }
          }
        }
        const productLists = cursor ? null : await exportSavedProductLists(name, shopper.owner);
        return { orders, unsupportedOrders, addresses, productLists, nextCursor: page.nextCursor };
      },
    }),
  ] as const;
}
