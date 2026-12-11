import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { z } from "zod";
import type { TanCommerceOptions } from "./types.ts";

const kindSchema = z.enum(["payment", "fulfillment"]);
const id = z.string().min(1).max(150);

export function checkoutRecoveryOps(grant?: TanCommerceOptions["authorizeCheckoutRecovery"]) {
  async function actor(kind: z.infer<typeof kindSchema>, { session, request }: CmsOpContext) {
    if (!session.isAuthenticated || !session.user) {
      throw new CmsError(
        "A CMS session is required.",
        request?.headers.get("cookie") ? "FORBIDDEN" : "UNAUTHORIZED",
      );
    }
    const collection = kind === "payment" ? "payment_confirmation" : "order";
    if (
      session.scope?.apiKeyId ||
      (session.scope?.collections && !session.scope.collections.includes(collection)) ||
      (!session.isAdmin && (!session.role || !(await grant?.(session, request))))
    ) {
      throw new CmsError("Checkout recovery access is required.", "FORBIDDEN");
    }
    return session.user.id;
  }

  return [
    defineOp({
      name: "tancommerceListCheckoutRecovery",
      method: "GET",
      access: "public",
      description: "List private checkout recovery targets for authorized CMS staff.",
      input: z.strictObject({ kind: kindSchema, cursor: id.optional() }),
      async run({ kind, cursor }, ctx) {
        await actor(kind, ctx);
        const { listCheckoutRecovery } = await import("./checkout-recovery.ts");
        return listCheckoutRecovery(kind, cursor);
      },
    }),
    defineOp({
      name: "tancommerceRetryPaymentConfirmation",
      method: "POST",
      access: "public",
      description: "Retry a recorded Stripe payment confirmation.",
      input: z.strictObject({ confirmationId: id }),
      async run({ confirmationId }, ctx) {
        const userId = await actor("payment", ctx);
        const { retryPaymentConfirmation } = await import("./checkout-recovery.ts");
        return retryPaymentConfirmation(confirmationId, userId);
      },
    }),
    defineOp({
      name: "tancommerceRetryFulfillment",
      method: "POST",
      access: "public",
      description: "Retry allocation for a paid order.",
      input: z.strictObject({ orderId: id }),
      async run({ orderId }, ctx) {
        const userId = await actor("fulfillment", ctx);
        const { retryOrderFulfillment } = await import("./checkout-recovery.ts");
        return retryOrderFulfillment(orderId, userId);
      },
    }),
  ] as const;
}

/** Operation definitions for hosts that register typed CMS client operations. */
export type CheckoutRecoveryOps = ReturnType<typeof checkoutRecoveryOps>;
