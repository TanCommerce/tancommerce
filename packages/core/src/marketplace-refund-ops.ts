import { CmsError, defineOp } from "@tanstack/cms-core";
import { z } from "zod";
import { marketplaceRefundSelectionSchema } from "./marketplace-refund-allocation.ts";
import type { MarketplaceRefundConfig } from "./types.ts";

const inputSchema = z.strictObject({
  orderId: z.string().min(1).max(256),
  requestId: z.uuid(),
  exposureAcknowledged: z.boolean(),
  selection: marketplaceRefundSelectionSchema,
});
const reserveSchema = inputSchema.extend({ reviewToken: z.hash("sha256") });

/** Opt-in reservation only; no agent exposure or provider request is enabled. */
export function marketplaceRefundOps(config: MarketplaceRefundConfig) {
  return [
    defineOp({
      name: "tancommerceReserveMarketplaceRefund",
      method: "POST",
      access: "public",
      description: "Reserve selected marketplace refund components for an authorized staff member.",
      input: reserveSchema,
      async run(input, ctx) {
        const { session, request } = ctx;
        if (
          !request ||
          !["api", "human"].includes(ctx.actor) ||
          session.agent ||
          !session.isAuthenticated ||
          !session.user ||
          !session.role ||
          session.scope?.apiKeyId ||
          (session.scope?.collections && !session.scope.collections.includes("order"))
        ) {
          throw new CmsError("Marketplace refund access is required.", "FORBIDDEN");
        }
        const validated = reserveSchema.parse(input);
        const actor = session.user.id;
        const { getCheckoutStorage } = await import("./checkout-store.ts");
        const storage = await getCheckoutStorage();
        return storage.transaction(async (transaction) => {
          let allowed: boolean;
          try {
            allowed = await config.authorize({
              session,
              request,
              transaction,
              orderId: validated.orderId,
              action: "reserve",
              selection: structuredClone(validated.selection),
              exposureAcknowledged: validated.exposureAcknowledged,
            });
          } catch {
            throw new CmsError("Marketplace refund authorization is unavailable.", "INTERNAL");
          }
          if (allowed !== true) {
            throw new CmsError("Marketplace refund access is required.", "FORBIDDEN");
          }
          const { reserveMarketplaceRefund } = await import("./marketplace-refund-reservation.ts");
          const { reviewToken, ...reservation } = validated;
          return reserveMarketplaceRefund(
            { ...reservation, actor },
            { expectedReview: reviewToken },
          );
        });
      },
    }),
    defineOp({
      name: "tancommerceGetMarketplaceRefund",
      method: "GET",
      access: "public",
      description: "Read an authorized marketplace refund and its seller exposure.",
      input: inputSchema.pick({ orderId: true, requestId: true }),
      async run(input, ctx) {
        const { session, request } = ctx;
        if (
          !request ||
          !["api", "human"].includes(ctx.actor) ||
          session.agent ||
          !session.isAuthenticated ||
          !session.user ||
          !session.role ||
          session.scope?.apiKeyId ||
          (session.scope?.collections && !session.scope.collections.includes("order"))
        ) {
          throw new CmsError("Marketplace refund access is required.", "FORBIDDEN");
        }
        const validated = inputSchema.pick({ orderId: true, requestId: true }).parse(input);
        const { readMarketplaceRefundStatus } = await import("./marketplace-refund-dispatch.ts");
        return readMarketplaceRefundStatus({
          ...validated,
          authorize: ({ transaction, selection, exposureAcknowledged }) =>
            config.authorize({
              session,
              request,
              transaction,
              orderId: validated.orderId,
              action: "read",
              selection,
              exposureAcknowledged,
            }),
        });
      },
    }),
    defineOp({
      name: "tancommercePreviewMarketplaceRefund",
      method: "GET",
      access: "public",
      description: "Review the selected refund and potential seller exposure before reserving it.",
      input: inputSchema.pick({ orderId: true, selection: true }),
      async run(input, ctx) {
        const { session, request } = ctx;
        if (
          !request ||
          !["api", "human"].includes(ctx.actor) ||
          session.agent ||
          !session.isAuthenticated ||
          !session.user ||
          !session.role ||
          session.scope?.apiKeyId ||
          (session.scope?.collections && !session.scope.collections.includes("order"))
        ) {
          throw new CmsError("Marketplace refund access is required.", "FORBIDDEN");
        }
        const validated = inputSchema.pick({ orderId: true, selection: true }).parse(input);
        const actor = session.user.id;
        const { getCheckoutStorage } = await import("./checkout-store.ts");
        const storage = await getCheckoutStorage();
        return storage.transaction(async (transaction) => {
          let allowed: boolean;
          try {
            allowed = await config.authorize({
              session,
              request,
              transaction,
              orderId: validated.orderId,
              action: "preview",
              selection: structuredClone(validated.selection),
              exposureAcknowledged: false,
            });
          } catch {
            throw new CmsError("Marketplace refund authorization is unavailable.", "INTERNAL");
          }
          if (allowed !== true) {
            throw new CmsError("Marketplace refund access is required.", "FORBIDDEN");
          }
          const { previewMarketplaceRefund } = await import("./marketplace-refund-reservation.ts");
          return previewMarketplaceRefund({ ...validated, actor });
        });
      },
    }),
    defineOp({
      name: "tancommerceRestockMarketplaceRefund",
      method: "POST",
      access: "public",
      description: "Restore the selected inventory after an authorized confirmed refund.",
      input: inputSchema.pick({ orderId: true, requestId: true }),
      async run(input, ctx) {
        const { session, request } = ctx;
        if (
          !request ||
          !["api", "human"].includes(ctx.actor) ||
          session.agent ||
          !session.isAuthenticated ||
          !session.user ||
          !session.role ||
          session.scope?.apiKeyId ||
          (session.scope?.collections && !session.scope.collections.includes("order"))
        ) {
          throw new CmsError("Marketplace refund access is required.", "FORBIDDEN");
        }
        const validated = inputSchema.pick({ orderId: true, requestId: true }).parse(input);
        const { restockMarketplaceRefund } = await import("./marketplace-refund-dispatch.ts");
        return restockMarketplaceRefund({
          ...validated,
          actor: session.user.id,
          authorize: ({ transaction, selection, exposureAcknowledged }) =>
            config.authorize({
              session,
              request,
              transaction,
              orderId: validated.orderId,
              action: "restock",
              selection,
              exposureAcknowledged,
            }),
        });
      },
    }),
    defineOp({
      name: "tancommerceRequestMarketplaceRefundNotice",
      method: "POST",
      access: "public",
      description: "Request a customer notice when the refund is confirmed.",
      input: inputSchema.pick({ orderId: true, requestId: true }),
      async run(input, ctx) {
        const { session, request } = ctx;
        if (
          !request ||
          !["api", "human"].includes(ctx.actor) ||
          session.agent ||
          !session.isAuthenticated ||
          !session.user ||
          !session.role ||
          session.scope?.apiKeyId ||
          (session.scope?.collections && !session.scope.collections.includes("order"))
        ) {
          throw new CmsError("Marketplace refund access is required.", "FORBIDDEN");
        }
        const validated = inputSchema.pick({ orderId: true, requestId: true }).parse(input);
        const { requestMarketplaceRefundNotice } = await import("./marketplace-refund-dispatch.ts");
        return requestMarketplaceRefundNotice({
          ...validated,
          actor: session.user.id,
          authorize: ({ transaction, selection, exposureAcknowledged }) =>
            config.authorize({
              session,
              request,
              transaction,
              orderId: validated.orderId,
              action: "notify",
              selection,
              exposureAcknowledged,
            }),
        });
      },
    }),
  ] as const;
}
