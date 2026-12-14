import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { z } from "zod";
import type { TanCommerceOptions } from "./types.ts";

const kindSchema = z.enum(["payment", "fulfillment"]);
const id = z.string().min(1).max(150);

export function checkoutRecoveryOps(
  grant?: TanCommerceOptions["authorizeCheckoutRecovery"],
  marketplace?: {
    marketplaceEnabled: boolean;
    authorizeGlobal?: TanCommerceOptions["authorizeGlobalMarketplaceRecovery"];
  },
) {
  async function actor(
    kind: z.infer<typeof kindSchema>,
    { session, request, actor }: CmsOpContext,
  ) {
    if (!session.isAuthenticated || !session.user) {
      throw new CmsError(
        "A CMS session is required.",
        request?.headers.get("cookie") ? "FORBIDDEN" : "UNAUTHORIZED",
      );
    }
    const collection = kind === "payment" ? "payment_confirmation" : "order";
    if (
      !request ||
      !["api", "human"].includes(actor) ||
      session.agent ||
      session.scope?.apiKeyId ||
      (session.scope?.collections && !session.scope.collections.includes(collection)) ||
      (!session.isAdmin && (!session.role || !(await grant?.(session, request))))
    ) {
      throw new CmsError("Checkout recovery access is required.", "FORBIDDEN");
    }
    let marketplaceHistory = marketplace?.marketplaceEnabled === true;
    if (!marketplaceHistory) {
      const { getCheckoutStorage } = await import("./checkout-store.ts");
      const storage = await getCheckoutStorage();
      const historical = await storage.queryDocuments({
        collections: ["checkout_attempt"],
        where: [{ field: "marketplaceEnabled", value: true, scalar: true }],
        limit: 1,
      });
      marketplaceHistory = historical.items.length > 0;
    }
    if (marketplaceHistory) {
      let global: boolean;
      try {
        global = (await marketplace?.authorizeGlobal?.(session, request)) === true;
      } catch {
        throw new CmsError("Checkout recovery authorization is unavailable.", "INTERNAL");
      }
      if (!global) {
        throw new CmsError("Global marketplace recovery access is required.", "FORBIDDEN");
      }
    }
    return { userId: session.user.id, marketplaceAuthorized: marketplaceHistory };
  }

  return [
    defineOp({
      name: "tancommerceListCheckoutRecovery",
      method: "GET",
      access: "public",
      description: "List private checkout recovery targets for authorized CMS staff.",
      input: z.strictObject({ kind: kindSchema, cursor: id.optional() }),
      async run({ kind, cursor }, ctx) {
        const authorization = await actor(kind, ctx);
        const { listCheckoutRecovery } = await import("./checkout-recovery.ts");
        return listCheckoutRecovery(kind, cursor, !authorization.marketplaceAuthorized);
      },
    }),
    defineOp({
      name: "tancommerceRetryPaymentConfirmation",
      method: "POST",
      access: "public",
      description: "Retry a recorded Stripe payment confirmation.",
      input: z.strictObject({ confirmationId: id }),
      async run({ confirmationId }, ctx) {
        const authorization = await actor("payment", ctx);
        const { retryPaymentConfirmation, assertNonMarketplaceRecoveryTarget } =
          await import("./checkout-recovery.ts");
        if (!authorization.marketplaceAuthorized) {
          await assertNonMarketplaceRecoveryTarget("payment", confirmationId);
        }
        return retryPaymentConfirmation(confirmationId, authorization.userId);
      },
    }),
    defineOp({
      name: "tancommerceRetryFulfillment",
      method: "POST",
      access: "public",
      description: "Retry allocation for a paid order.",
      input: z.strictObject({ orderId: id }),
      async run({ orderId }, ctx) {
        const authorization = await actor("fulfillment", ctx);
        const { retryOrderFulfillment, assertNonMarketplaceRecoveryTarget } =
          await import("./checkout-recovery.ts");
        if (!authorization.marketplaceAuthorized) {
          await assertNonMarketplaceRecoveryTarget("fulfillment", orderId);
        }
        return retryOrderFulfillment(orderId, authorization.userId);
      },
    }),
  ] as const;
}

/** Operation definitions for hosts that register typed CMS client operations. */
export type CheckoutRecoveryOps = ReturnType<typeof checkoutRecoveryOps>;
