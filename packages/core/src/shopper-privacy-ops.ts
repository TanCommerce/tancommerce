import { CmsError, defineOp } from "@tanstack/cms-core";
import { z } from "zod";
import { requireAccountShopper } from "./shopper-account.ts";
import { shopperAddressBookSchema } from "./shopper-address.ts";
import type { savedShippingAddressBookSchema } from "./shopper-address.ts";
import { exportSavedProductLists } from "./shopper-product-lists.ts";
import {
  exportShopperOrder,
  listShopperOrders,
  shopperOrderIdSchema,
} from "./shopper-order-history.ts";
import type { ResolveCartOwner, TanCommerceOptions } from "./types.ts";

const inputSchema = z.strictObject({
  cursor: shopperOrderIdSchema.optional(),
  limit: z.int().min(1).max(25).default(25),
});

/** Account-scoped, paginated export of the commerce data currently supported. */
export function shopperPrivacyOps(
  name: string,
  resolveOwner: ResolveCartOwner,
  resolveKind: TanCommerceOptions["resolveShopperKind"],
  addressBook: TanCommerceOptions["shopperAddresses"],
  nativeShippingAddressBook = false,
  saveForLater = false,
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
        const page = await listShopperOrders(name, shopper.owner, { cursor, limit }, true);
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
              savedShipping?: z.infer<typeof savedShippingAddressBookSchema>;
            }
          | null = null;
        if (!cursor) {
          if (!addressBook && !nativeShippingAddressBook) {
            addresses = { status: "not_configured" };
          } else {
            try {
              const data = addressBook
                ? shopperAddressBookSchema.parse(await addressBook.read(shopper))
                : { billing: null, shipping: null };
              if (nativeShippingAddressBook) {
                const { readShippingAddressBook } =
                  await import("./shopper-shipping-address-book.ts");
                const savedShipping = await readShippingAddressBook({
                  store: name,
                  owner: shopper.owner,
                  readLegacy: async () => data.shipping,
                });
                addresses = {
                  status: "available",
                  billing: data.billing,
                  shipping:
                    savedShipping.addresses.find(({ id }) => id === savedShipping.defaultId)
                      ?.address ?? null,
                  savedShipping,
                };
              } else {
                addresses = { status: "available", ...data };
              }
            } catch {
              throw new CmsError("Saved shopper addresses are unavailable.", "INTERNAL");
            }
          }
        }
        const productLists = cursor ? null : await exportSavedProductLists(name, shopper.owner);
        const savedCartItems =
          !cursor && saveForLater
            ? await (
                await import("./saved-cart-items.ts")
              ).exportSavedCartItems(name, shopper.owner)
            : null;
        return {
          orders,
          unsupportedOrders,
          addresses,
          productLists,
          savedCartItems,
          nextCursor: page.nextCursor,
        };
      },
    }),
  ] as const;
}
