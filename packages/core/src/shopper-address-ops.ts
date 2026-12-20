import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { z } from "zod";
import type { ResolveCartOwner, TanCommerceOptions } from "./types.ts";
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

async function requireAccountShopper(
  context: CmsOpContext,
  resolveOwner: ResolveCartOwner,
  resolveKind: TanCommerceOptions["resolveShopperKind"],
) {
  const { request, session, actor } = context;
  if (!request || !["api", "human"].includes(actor) || session.agent || session.scope?.apiKeyId) {
    throw new CmsError("A signed-in shopper session is required.", "UNAUTHORIZED");
  }
  if (!resolveKind) {
    throw new CmsError("Account address identity is not configured.", "NOT_CONFIGURED");
  }

  let kind: Awaited<ReturnType<NonNullable<typeof resolveKind>>>;
  try {
    kind = await resolveKind(request);
  } catch {
    throw new CmsError("Shopper identity is unavailable.", "INTERNAL");
  }
  if (kind !== "account") {
    throw new CmsError("Saved addresses require a signed-in shopper account.", "UNAUTHORIZED");
  }

  let owner: string | null;
  try {
    owner = await resolveOwner(request);
  } catch {
    throw new CmsError("Shopper identity is unavailable.", "INTERNAL");
  }
  if (!owner?.trim()) {
    throw new CmsError("A signed-in shopper session is required.", "UNAUTHORIZED");
  }
  return { owner, request };
}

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
