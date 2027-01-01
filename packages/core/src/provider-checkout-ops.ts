import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { z } from "zod";
import type {
  ProviderCheckoutOptions,
  ProviderCheckoutRouteOptions,
  ResolveCartOwner,
  TanCommerceOptions,
} from "./types.ts";

const checkoutId = z.string().regex(/^checkout-[a-f0-9]{64}$/);

/** The provider, scope, currency requirements and verifier are server configuration. */
export function providerCheckoutOps(
  name: string,
  resolveOwner: ResolveCartOwner,
  config: ProviderCheckoutOptions,
  resolveShopperKind?: TanCommerceOptions["resolveShopperKind"],
) {
  const routes: Array<ProviderCheckoutRouteOptions> = [config, ...(config.alternatives ?? [])].map(
    (route) => ({
      ...route,
      scope: { ...route.scope },
      requirements: structuredClone(route.requirements),
    }),
  );
  const configuredIds = new Set<string>();
  for (const route of routes) {
    if (typeof route.verify !== "function") {
      throw new Error("Provider payment verification is required.");
    }
    if (!/^[a-z][a-z0-9_-]{0,63}$/.test(route.providerId) || configuredIds.has(route.providerId)) {
      throw new Error("Provider checkout IDs must be unique and valid.");
    }
    configuredIds.add(route.providerId);
  }
  async function owner(ctx: CmsOpContext) {
    if (
      !ctx.request ||
      !["api", "human"].includes(ctx.actor) ||
      ctx.session.agent ||
      ctx.session.scope?.apiKeyId
    ) {
      throw new CmsError("A shopper session is required.", "UNAUTHORIZED");
    }
    const resolved = await resolveOwner(ctx.request);
    if (!resolved?.trim()) {
      throw new CmsError("A shopper session is required.", "UNAUTHORIZED");
    }
    return resolved;
  }
  return [
    defineOp({
      name: "tancommerceListPaymentProviders",
      method: "GET",
      access: "public",
      description: "List host-approved payment methods for the current shopper's checkout.",
      input: z.strictObject({ checkoutId }),
      async run(input, ctx) {
        const shopper = await owner(ctx);
        const { cartId } = await import("./cart-store.ts");
        const { getCheckoutStorage, readReservation } = await import("./checkout-store.ts");
        const { checkoutAttemptCollection } = await import("./collections/index.ts");
        const { hasMarketplaceState } = await import("./marketplace-state.ts");
        const { validateMarketplaceAllocationSnapshot } =
          await import("./marketplace-refund-allocation.ts");
        const storage = await getCheckoutStorage();
        const row = await storage.getDocument(checkoutAttemptCollection.name, input.checkoutId);
        if (!row || row.deletedAt || row.doc.cartKey !== cartId(name, shopper)) {
          throw new CmsError("Checkout not found.", "NOT_FOUND");
        }
        const reservation = readReservation(row.doc);
        const marketplaceCheckout = hasMarketplaceState(row.doc);
        return routes.flatMap((route) => {
          try {
            const marketplaceRequirement = route.requirements.marketplace;
            const expectedTiming =
              route.providerId === "paystack"
                ? "payment"
                : route.providerId === "flutterwave"
                  ? "fulfillment"
                  : undefined;
            if (
              route.requirements.currency !== reservation.quote.currency ||
              (marketplaceCheckout
                ? !expectedTiming ||
                  !route.marketplace ||
                  typeof route.marketplace.resolveSellerSubjects !== "function" ||
                  marketplaceRequirement?.timing !== expectedTiming ||
                  marketplaceRequirement.feeBearer !== "platform"
                : Boolean(route.requirements.marketplace))
            ) {
              return [];
            }
            if (marketplaceCheckout) {
              const allocation = validateMarketplaceAllocationSnapshot(
                row.doc.marketplaceAllocation,
              );
              if (
                allocation.currency !== reservation.quote.currency ||
                allocation.payableAmount !== reservation.quote.payableAmount ||
                allocation.routing !== expectedTiming ||
                allocation.feeBearer !== marketplaceRequirement?.feeBearer
              ) {
                return [];
              }
            }
            const provider = route.registry.requireCheckout(
              route.scope,
              route.providerId,
              route.requirements,
            );
            return [
              {
                id: provider.id,
                label: provider.label,
                currency: route.requirements.currency,
                style: route.requirements.style,
                paymentMethods: [...route.requirements.paymentMethods],
                features: [...route.requirements.features],
                marketplace: route.requirements.marketplace
                  ? { ...route.requirements.marketplace }
                  : null,
              },
            ];
          } catch {
            return [];
          }
        });
      },
    }),
    defineOp({
      name: "tancommerceStartProviderCheckout",
      method: "POST",
      access: "public",
      description: "Start the server-configured provider checkout for the current shopper.",
      input: z.strictObject({
        checkoutId,
        customerEmail: z.string().trim().max(254).pipe(z.email()),
        providerId: z
          .string()
          .regex(/^[a-z][a-z0-9_-]{0,63}$/)
          .optional(),
      }),
      async run(input, ctx) {
        const shopper = await owner(ctx);
        const { assertGuestCheckoutAllowed } = await import("./guest-checkout-settings.ts");
        await assertGuestCheckoutAllowed(
          ctx.request && resolveShopperKind ? await resolveShopperKind(ctx.request) : undefined,
        );
        const { assertCheckoutPaymentSelection } = await import("./payment-selection-settings.ts");
        await assertCheckoutPaymentSelection(Boolean(input.providerId));
        const providerId = input.providerId ?? (routes.length === 1 ? routes[0]?.providerId : null);
        const route = routes.find((candidate) => candidate.providerId === providerId);
        if (!route) {
          throw new CmsError("Select an available payment provider.", "BAD_REQUEST", {
            reason: "PAYMENT_PROVIDER_UNAVAILABLE",
          });
        }
        try {
          route.registry.requireCheckout(route.scope, route.providerId, route.requirements);
        } catch {
          throw new CmsError("The selected payment provider is unavailable.", "NOT_CONFIGURED", {
            reason: "PAYMENT_PROVIDER_UNAVAILABLE",
          });
        }
        const { startProviderCheckout } = await import("./provider-checkout-start.ts");
        return startProviderCheckout(name, shopper, input.checkoutId, route, input.customerEmail);
      },
    }),
    defineOp({
      name: "tancommerceStartExistingOrderPayment",
      method: "POST",
      access: "public",
      description:
        "Start a configured hosted provider payment for an eligible unpaid order owned by the current shopper.",
      input: z.strictObject({
        orderId: checkoutId,
        providerId: z
          .string()
          .regex(/^[a-z][a-z0-9_-]{0,63}$/)
          .optional(),
      }),
      async run(input, ctx) {
        const shopper = await owner(ctx);
        const { assertCheckoutPaymentSelection } = await import("./payment-selection-settings.ts");
        await assertCheckoutPaymentSelection(Boolean(input.providerId));
        const providerId = input.providerId ?? (routes.length === 1 ? routes[0]?.providerId : null);
        const route = routes.find((candidate) => candidate.providerId === providerId);
        if (!route) {
          throw new CmsError("Select an available payment provider.", "BAD_REQUEST", {
            reason: "PAYMENT_PROVIDER_UNAVAILABLE",
          });
        }
        try {
          route.registry.requireCheckout(route.scope, route.providerId, route.requirements);
        } catch {
          throw new CmsError("The selected payment provider is unavailable.", "NOT_CONFIGURED", {
            reason: "PAYMENT_PROVIDER_UNAVAILABLE",
          });
        }
        const { startExistingOrderPayment } = await import("./provider-checkout-start.ts");
        return startExistingOrderPayment(name, shopper, input.orderId, route);
      },
    }),
    defineOp({
      name: "tancommerceReconcileProviderCheckout",
      method: "POST",
      access: "public",
      description: "Verify the current shopper's provider payment on the server.",
      input: z.strictObject({ checkoutId }),
      async run(input, ctx) {
        const shopper = await owner(ctx);
        const { cartId } = await import("./cart-store.ts");
        const { getCheckoutStorage } = await import("./checkout-store.ts");
        const { checkoutAttemptCollection } = await import("./collections/index.ts");
        const { providerAttemptSchema } = await import("./provider-checkout-start.ts");
        const storage = await getCheckoutStorage();
        const row = await storage.getDocument(checkoutAttemptCollection.name, input.checkoutId);
        if (!row || row.deletedAt || row.doc.cartKey !== cartId(name, shopper)) {
          throw new CmsError("Checkout not found.", "NOT_FOUND");
        }
        const attempt = providerAttemptSchema.safeParse(row.doc.providerAttempt);
        const route = attempt.success
          ? routes.find(
              (candidate) =>
                candidate.providerId === attempt.data.provider &&
                JSON.stringify(candidate.scope) === JSON.stringify(attempt.data.scope),
            )
          : undefined;
        if (!route) {
          return { status: "pending" as const };
        }
        const { reconcileProviderCheckout } = await import("./provider-checkout-settlement.ts");
        const status = await reconcileProviderCheckout({
          checkoutId: input.checkoutId,
          providerId: route.providerId,
          scope: { ...route.scope },
          verify: route.verify,
        });
        return { status };
      },
    }),
  ] as const;
}
