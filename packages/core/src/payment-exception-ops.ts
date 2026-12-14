import { CmsError, defineOp } from "@tanstack/cms-core";
import { z } from "zod";
import type { PaymentExceptionConfig } from "./types.ts";

const orderInput = z.strictObject({ orderId: z.string().regex(/^checkout-[a-f0-9]{64}$/) });
const listInput = z.strictObject({
  cursor: z.string().min(1).max(1024).optional(),
  limit: z.int().min(1).max(100).optional(),
});

/** The host grant is required in addition to an authenticated staff session. */
export function paymentExceptionOps(config: PaymentExceptionConfig) {
  return [
    defineOp({
      name: "tancommerceGetPaymentException",
      method: "GET",
      access: "public",
      description: "Read the payment exception for an authorized staff member.",
      input: orderInput,
      async run(input, ctx) {
        const { request, session } = ctx;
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
          throw new CmsError("Payment exception access is required.", "FORBIDDEN");
        }
        const { readPaymentException } = await import("./payment-exception.ts");
        return readPaymentException({
          ...orderInput.parse(input),
          authorize: ({ transaction, orderId }) =>
            config.authorize({ session, request, transaction, orderId, action: "read" }),
        });
      },
    }),
    defineOp({
      name: "tancommerceListPaymentExceptions",
      method: "GET",
      access: "public",
      description: "List payment exceptions within the staff member's authorized order scope.",
      input: listInput,
      async run(input, ctx) {
        const { request, session } = ctx;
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
          throw new CmsError("Payment exception access is required.", "FORBIDDEN");
        }
        if (!config.listAuthorizedOrders) {
          throw new CmsError("Payment exception discovery is not configured.", "NOT_CONFIGURED");
        }
        let page: { orderIds: Array<string>; nextCursor: string | null };
        const validated = listInput.parse(input);
        const limit = validated.limit ?? 25;
        try {
          page = z
            .strictObject({
              orderIds: z.array(z.string().regex(/^checkout-[a-f0-9]{64}$/)).max(limit),
              nextCursor: z.string().min(1).max(1024).nullable(),
            })
            .parse(
              await config.listAuthorizedOrders({
                session,
                request,
                cursor: validated.cursor,
                limit,
              }),
            );
        } catch {
          throw new CmsError("Payment exception discovery is unavailable.", "INTERNAL");
        }
        const { listPaymentExceptions } = await import("./payment-exception.ts");
        const items = await listPaymentExceptions({
          orderIds: page.orderIds,
          authorize: ({ transaction, orderId }) =>
            config.authorize({ session, request, transaction, orderId, action: "list" }),
        });
        return { items, nextCursor: page.nextCursor };
      },
    }),
    defineOp({
      name: "tancommerceAcknowledgePaymentException",
      method: "POST",
      access: "public",
      description:
        "Acknowledge an open payment exception within the staff member's authorized scope.",
      input: orderInput,
      async run(input, ctx) {
        const { request, session } = ctx;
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
          throw new CmsError("Payment exception access is required.", "FORBIDDEN");
        }
        const { acknowledgePaymentException } = await import("./payment-exception.ts");
        return acknowledgePaymentException({
          ...orderInput.parse(input),
          actor: session.user.id,
          authorize: ({ transaction, orderId }) =>
            config.authorize({ session, request, transaction, orderId, action: "acknowledge" }),
        });
      },
    }),
  ] as const;
}
