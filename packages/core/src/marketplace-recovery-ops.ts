import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { z } from "zod";
import type { MarketplaceRecoveryConfig } from "./types.ts";
import type { RecoveryGuard } from "./recovery-guard.ts";
import { hasMarketplaceState } from "./marketplace-state.ts";

const kindSchema = z.enum(["payment", "fulfillment"]);
const target = z.string().min(1).max(150);
const listSchema = z.strictObject({
  kind: kindSchema,
  cursor: z.string().min(1).max(1024).optional(),
  limit: z.int().min(1).max(100).optional(),
});
const retrySchema = z.strictObject({ kind: kindSchema, targetId: target });

function staff(ctx: CmsOpContext, kind: z.infer<typeof kindSchema>) {
  const { request, session } = ctx;
  const collection = kind === "payment" ? "payment_confirmation" : "order";
  if (
    !request ||
    !["api", "human"].includes(ctx.actor) ||
    session.agent ||
    !session.isAuthenticated ||
    !session.user ||
    !session.role ||
    session.scope?.apiKeyId ||
    (session.scope?.collections && !session.scope.collections.includes(collection))
  ) {
    throw new CmsError("Marketplace recovery access is required.", "FORBIDDEN");
  }
  return { request, session, actor: session.user.id };
}

/** Host-provided target discovery and transaction-bound authorization are mandatory. */
export function marketplaceRecoveryOps(config: MarketplaceRecoveryConfig) {
  function guard(
    ctx: CmsOpContext,
    kind: z.infer<typeof kindSchema>,
    action: "read" | "retry",
  ): RecoveryGuard {
    const { request, session } = staff(ctx, kind);
    return async (transaction, checkoutId) => {
      const attempt = await transaction.getDocument("checkout_attempt", checkoutId);
      return Boolean(
        attempt &&
        !attempt.deletedAt &&
        hasMarketplaceState(attempt.doc) &&
        (await config.authorize({ session, request, transaction, checkoutId, kind, action })) ===
          true,
      );
    };
  }
  return [
    defineOp({
      name: "tancommerceListMarketplaceRecovery",
      method: "GET",
      access: "public",
      description: "List marketplace recovery targets within the authorized staff scope.",
      input: listSchema,
      async run(input, ctx) {
        const data = listSchema.parse(input);
        const { request, session } = staff(ctx, data.kind);
        const limit = data.limit ?? 25;
        let page: { targetIds: Array<string>; nextCursor: string | null };
        try {
          page = z
            .strictObject({
              targetIds: z.array(target).max(limit),
              nextCursor: z.string().min(1).max(1024).nullable(),
            })
            .parse(
              await config.listAuthorizedTargets({
                session,
                request,
                kind: data.kind,
                cursor: data.cursor,
                limit,
              }),
            );
        } catch {
          throw new CmsError("Marketplace recovery discovery is unavailable.", "INTERNAL");
        }
        if (new Set(page.targetIds).size !== page.targetIds.length) {
          throw new CmsError("Marketplace recovery page is invalid.", "CONFLICT");
        }
        const { readScopedMarketplaceRecoveryTarget } = await import("./checkout-recovery.ts");
        const authorize = guard(ctx, data.kind, "read");
        const items = [];
        for (const targetId of page.targetIds) {
          const item = await readScopedMarketplaceRecoveryTarget(data.kind, targetId, authorize);
          if (item) {
            items.push(item);
          }
        }
        return { items, nextCursor: page.nextCursor };
      },
    }),
    defineOp({
      name: "tancommerceRetryMarketplaceRecovery",
      method: "POST",
      access: "public",
      description: "Retry a marketplace recovery target within the authorized staff scope.",
      input: retrySchema,
      async run(input, ctx) {
        const data = retrySchema.parse(input);
        const { actor } = staff(ctx, data.kind);
        const authorize = guard(ctx, data.kind, "retry");
        const { retryOrderFulfillment, retryPaymentConfirmation } =
          await import("./checkout-recovery.ts");
        return data.kind === "payment"
          ? retryPaymentConfirmation(data.targetId, actor, authorize)
          : retryOrderFulfillment(data.targetId, actor, authorize);
      },
    }),
    defineOp({
      name: "tancommerceGetMarketplaceDispute",
      method: "GET",
      access: "public",
      description: "Read a dispute observation for a whole-order authorized staff member.",
      input: z.strictObject({ disputeObservationId: z.string().regex(/^dispute-[a-f0-9]{64}$/) }),
      async run(input, ctx) {
        staff(ctx, "fulfillment");
        const authorize = guard(ctx, "fulfillment", "read");
        const { readMarketplaceDispute } = await import("./marketplace-disputes.ts");
        return readMarketplaceDispute({
          ...input,
          authorize: ({ transaction, orderId }) => authorize(transaction, orderId),
        });
      },
    }),
    defineOp({
      name: "tancommerceListMarketplaceDisputes",
      method: "GET",
      access: "public",
      description: "List dispute observations for an authorized marketplace order.",
      input: z.strictObject({
        orderId: z.string().regex(/^checkout-[a-f0-9]{64}$/),
        cursor: z
          .string()
          .regex(/^dispute-[a-f0-9]{64}$/)
          .optional(),
        limit: z.int().min(1).max(100).optional(),
      }),
      async run(input, ctx) {
        staff(ctx, "fulfillment");
        const authorize = guard(ctx, "fulfillment", "read");
        const { listMarketplaceDisputes } = await import("./marketplace-disputes.ts");
        return listMarketplaceDisputes({
          ...input,
          authorize: ({ transaction, orderId }) => authorize(transaction, orderId),
        });
      },
    }),
    defineOp({
      name: "tancommerceAcknowledgeMarketplaceDisputeAlert",
      method: "POST",
      access: "public",
      description: "Acknowledge a dispute alert for an authorized whole-order staff member.",
      input: z.strictObject({ disputeObservationId: z.string().regex(/^dispute-[a-f0-9]{64}$/) }),
      async run(input, ctx) {
        const { actor } = staff(ctx, "fulfillment");
        const authorize = guard(ctx, "fulfillment", "read");
        const { acknowledgeMarketplaceDisputeAlert } = await import("./marketplace-disputes.ts");
        return acknowledgeMarketplaceDisputeAlert({
          ...input,
          actor,
          authorize: ({ transaction, orderId }) => authorize(transaction, orderId),
        });
      },
    }),
  ] as const;
}
