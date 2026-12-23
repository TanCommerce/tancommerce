import { CmsError, defineOp } from "@tanstack/cms-core";
import { z } from "zod";
import type { ResolveCartOwner, TanCommerceOptions } from "./types.ts";
import { requireAccountShopper } from "./shopper-account.ts";
import {
  shopperAddressBookSchema,
  shopperAddressKindSchema,
  shopperAddressSchema,
} from "./shopper-address.ts";

const emptyInput = z.strictObject({});
const saveInput = z.strictObject({
  kind: shopperAddressKindSchema,
  address: shopperAddressSchema.nullable(),
});

function unavailableAddressStore() {
  return new CmsError("Saved shopper addresses are not configured by this host.", "NOT_CONFIGURED");
}

export function shopperAddressOps(
  resolveOwner: ResolveCartOwner,
  resolveKind: TanCommerceOptions["resolveShopperKind"],
  addressBook: TanCommerceOptions["shopperAddresses"],
) {
  return [
    defineOp({
      name: "tancommerceGetMyAddresses",
      method: "GET",
      access: "public",
      description: "Read the current signed-in shopper's billing and shipping addresses.",
      input: emptyInput,
      async run(_input, context) {
        const shopper = await requireAccountShopper(context, resolveOwner, resolveKind);
        if (!addressBook) {
          return { configured: false, billing: null, shipping: null };
        }
        try {
          const addresses = shopperAddressBookSchema.safeParse(
            await addressBook.read({ request: shopper.request, owner: shopper.owner }),
          );
          if (!addresses.success) {
            throw new Error("Host address data does not match the public address contract.");
          }
          return { configured: true, ...addresses.data };
        } catch {
          throw new CmsError("Saved shopper addresses are unavailable.", "INTERNAL");
        }
      },
    }),
    defineOp({
      name: "tancommerceSaveMyAddress",
      method: "POST",
      access: "public",
      description: "Save or clear one address belonging to the current signed-in shopper.",
      input: saveInput,
      async run({ kind, address }, context) {
        const shopper = await requireAccountShopper(context, resolveOwner, resolveKind);
        if (!addressBook) {
          throw unavailableAddressStore();
        }
        try {
          await addressBook.save({ request: shopper.request, owner: shopper.owner, kind, address });
        } catch {
          throw new CmsError("Saved shopper address could not be updated.", "INTERNAL");
        }
        return { saved: true };
      },
    }),
  ] as const;
}
