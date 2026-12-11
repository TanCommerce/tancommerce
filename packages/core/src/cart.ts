import { CmsError, defineOp } from "@tanstack/cms-core";
import { z } from "zod";
import { STAFF_ROLES } from "./access.ts";
import type { ResolveCartOwner, StripeCheckoutOptions, TanCommerceOptions } from "./types.ts";
import { checkoutRecoveryOps } from "./checkout-recovery-ops.ts";

export function createCartOps(
  name: string,
  resolveOwner: ResolveCartOwner,
  checkout = false,
  stripeCheckout?: StripeCheckoutOptions,
  options: Pick<
    TanCommerceOptions,
    "resolveShopperKind" | "authorizeCheckoutRecovery" | "validationExtensions"
  > = {},
) {
  async function requireOwner(request?: Request) {
    const owner = request && (await resolveOwner(request));
    if (!request || !owner?.trim()) {
      throw new CmsError("A shopper session is required.", "UNAUTHORIZED");
    }
    return { owner, request };
  }

  return [
    defineOp({
      name: "tancommerceGetCart",
      method: "GET",
      access: "public",
      description: "Read the current shopper's cart.",
      input: z.strictObject({}),
      async run(_input, { request }) {
        const { owner } = await requireOwner(request);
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
        const { owner, request: shopperRequest } = await requireOwner(request);
        const { setCartItem } = await import("./cart-store.ts");
        return setCartItem(
          name,
          owner,
          variantId,
          quantity,
          shopperRequest,
          options.validationExtensions,
        );
      },
    }),
    defineOp({
      name: "tancommerceGetCheckoutQuote",
      method: "GET",
      access: "public",
      description: "Recalculate the current shopper's cart from the published catalog.",
      input: z.strictObject({}),
      async run(_input, { request }) {
        const shopper = await requireOwner(request);
        const { getCheckoutQuote } = await import("./checkout-quote.ts");
        return getCheckoutQuote(name, shopper.owner, {
          request: shopper.request,
          resolveAdjustments: stripeCheckout?.resolveAdjustments,
          validationExtensions: options.validationExtensions,
        });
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
              const shopper = await requireOwner(request);
              const { confirmCheckout } = await import("./checkout-store.ts");
              return confirmCheckout(
                name,
                shopper.owner,
                quoteVersion,
                requestId,
                {
                  request: shopper.request,
                  resolveAdjustments: stripeCheckout?.resolveAdjustments,
                  validationExtensions: options.validationExtensions,
                },
                await options.resolveShopperKind?.(shopper.request),
              );
            },
          }),
          defineOp({
            name: "tancommerceStartCheckout",
            method: "POST",
            access: "public",
            description: "Start or resume the verified shopper's confirmed Stripe checkout.",
            input: z.strictObject({
              checkoutId: z.string().regex(/^checkout-[a-f0-9]{64}$/),
              customerEmail: z.string().trim().max(254).pipe(z.email()).optional(),
            }),
            async run({ checkoutId, customerEmail }, { request }) {
              const { owner } = await requireOwner(request);
              const { startCheckout } = await import("./checkout-start.ts");
              return startCheckout(name, owner, checkoutId, stripeCheckout, customerEmail);
            },
          }),
          defineOp({
            name: "tancommerceGetCheckoutStatus",
            method: "GET",
            access: "public",
            description: "Read the persisted payment and order status for a checkout.",
            input: z.strictObject({ checkoutId: z.string().regex(/^checkout-[a-f0-9]{64}$/) }),
            async run({ checkoutId }, { request, session }) {
              const staff =
                session.isAuthenticated &&
                !session.scope?.apiKeyId &&
                (!session.scope?.collections || session.scope.collections.includes("order")) &&
                STAFF_ROLES.some((role) => session.user?.role === role);
              const owner = !staff && request ? await resolveOwner(request) : null;
              if (!staff && !owner?.trim()) {
                throw new CmsError("A shopper session is required.", "UNAUTHORIZED");
              }
              const { getCheckoutStatus } = await import("./checkout-settlement.ts");
              return getCheckoutStatus(name, checkoutId, owner, staff);
            },
          }),
          defineOp({
            name: "tancommerceCancelCheckout",
            method: "POST",
            access: "public",
            description: "Cancel an unpaid checkout owned by the current shopper.",
            input: z.strictObject({ checkoutId: z.string().regex(/^checkout-[a-f0-9]{64}$/) }),
            async run({ checkoutId }, { request }) {
              const { owner } = await requireOwner(request);
              const { cancelCheckout } = await import("./checkout-cancellation.ts");
              return cancelCheckout(name, owner, checkoutId);
            },
          }),
          ...checkoutRecoveryOps(options.authorizeCheckoutRecovery),
        ]
      : []),
  ];
}

/** Operation types for a host's CMS client registration. */
export type CheckoutOps = ReturnType<typeof createCartOps>;
