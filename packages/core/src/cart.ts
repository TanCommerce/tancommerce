import { CmsError, defineOp } from "@tanstack/cms-core";
import { z } from "zod";
import type { ResolveCartOwner } from "./types.ts";

export function createCartOps(name: string, resolveOwner: ResolveCartOwner, checkout = false) {
  async function requireOwner(request?: Request) {
    const owner = request && (await resolveOwner(request));
    if (!owner?.trim()) {
      throw new CmsError("A shopper session is required.", "UNAUTHORIZED");
    }
    return owner;
  }

  return [
    defineOp({
      name: "tancommerceGetCart",
      method: "GET",
      access: "public",
      description: "Read the current shopper's cart.",
      input: z.strictObject({}),
      async run(_input, { request }) {
        const owner = await requireOwner(request);
        // Keep the storage module out of entry points consumed by the storefront browser.
        const { getCart } = await import("./cart-store.ts");
        return getCart(name, owner);
      },
    }),
    defineOp({
      name: "tancommerceSetCartItem",
      method: "POST",
      access: "public",
      description: "Set the quantity of a variant in the current shopper's cart.",
      input: z.strictObject({
        variantId: z.string().min(1).max(200),
        quantity: z.int().nonnegative(),
      }),
      async run({ variantId, quantity }, { request }) {
        const owner = await requireOwner(request);
        const { setCartItem } = await import("./cart-store.ts");
        return setCartItem(name, owner, variantId, quantity);
      },
    }),
    defineOp({
      name: "tancommerceGetCheckoutQuote",
      method: "GET",
      access: "public",
      description: "Recalculate the current shopper's cart from the published catalog.",
      input: z.strictObject({}),
      async run(_input, { request }) {
        const owner = await requireOwner(request);
        const { getCheckoutQuote } = await import("./checkout-quote.ts");
        return getCheckoutQuote(name, owner);
      },
    }),
    ...(checkout
      ? [
          defineOp({
            name: "tancommerceConfirmCheckout",
            method: "POST",
            access: "public",
            description: "Confirm a reviewed quote and reserve the current shopper's stock.",
            input: z.strictObject({
              quoteVersion: z.hash("sha256"),
              requestId: z.uuid(),
            }),
            async run({ quoteVersion, requestId }, { request }) {
              const owner = await requireOwner(request);
              const { confirmCheckout } = await import("./checkout-store.ts");
              return confirmCheckout(name, owner, quoteVersion, requestId);
            },
          }),
        ]
      : []),
  ];
}
