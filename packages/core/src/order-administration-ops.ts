import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { z } from "zod";
import type { OrderAdministrationConfig, OrderStatus } from "./types.ts";
import {
  markAuthorizedStoreOrderFulfilled,
  readAuthorizedStoreOrder,
  storeOrderSummary,
} from "./order-administration.ts";

const idSchema = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const statusSchema: z.ZodType<OrderStatus> = z.enum([
  "pending",
  "on-hold",
  "processing",
  "paid",
  "fulfilled",
  "cancelled",
  "refunded",
  "partially_refunded",
]);
const listInputSchema = z.strictObject({
  status: statusSchema.optional(),
  search: z.string().trim().min(1).max(100).optional(),
  cursor: z.string().min(1).max(1024).optional(),
  limit: z.int().min(1).max(50).optional(),
});
const readInputSchema = z.strictObject({ orderId: idSchema });

function requireStaffOrderAccess(context: CmsOpContext) {
  const { request, session } = context;
  if (
    !request ||
    !["api", "human"].includes(context.actor) ||
    session.agent ||
    !session.isAuthenticated ||
    !session.user ||
    !session.role ||
    !session.permissions.includes("content.read") ||
    session.scope?.apiKeyId ||
    (session.scope?.collections && !session.scope.collections.includes("order"))
  ) {
    throw new CmsError("Authorized staff order access is required.", "FORBIDDEN");
  }
  return { request, session };
}

function requireStaffOrderFulfillmentAccess(context: CmsOpContext) {
  const staff = requireStaffOrderAccess(context);
  if (!context.session.permissions.includes("content.publish")) {
    throw new CmsError("Order completion requires the CMS publish permission.", "FORBIDDEN");
  }
  return staff;
}

export function orderAdministrationOps(config: OrderAdministrationConfig) {
  return [
    defineOp({
      name: "tancommerceListAdminOrders",
      method: "GET",
      access: "public",
      description: "List order summaries in the current staff member's authorized host scope.",
      input: listInputSchema,
      async run(input, context) {
        const staff = requireStaffOrderAccess(context);
        const data = listInputSchema.parse(input);
        const limit = data.limit ?? 25;
        let page: { orderIds: Array<string>; nextCursor: string | null };
        try {
          page = z
            .strictObject({
              orderIds: z.array(idSchema).max(limit),
              nextCursor: z.string().min(1).max(1024).nullable(),
            })
            .parse(
              await config.listAuthorizedOrders({
                ...staff,
                cursor: data.cursor,
                limit,
                status: data.status,
                search: data.search,
              }),
            );
        } catch {
          throw new CmsError("Authorized order discovery is unavailable.", "INTERNAL");
        }
        if (new Set(page.orderIds).size !== page.orderIds.length) {
          throw new CmsError("Authorized order discovery is unavailable.", "INTERNAL");
        }
        const items = [];
        for (const orderId of page.orderIds) {
          try {
            const detail = await readAuthorizedStoreOrder({
              orderId,
              authorize: ({ transaction, orderId: authorizedOrderId }) =>
                config.authorize({
                  ...staff,
                  transaction,
                  orderId: authorizedOrderId,
                }),
            });
            items.push(storeOrderSummary(detail));
          } catch (error) {
            if (!(error instanceof CmsError) || error.code !== "NOT_FOUND") {
              throw error;
            }
          }
        }
        return { items, nextCursor: page.nextCursor };
      },
    }),
    defineOp({
      name: "tancommerceGetAdminOrder",
      method: "GET",
      access: "public",
      description: "Read one order after host authorization in its storage transaction.",
      input: readInputSchema,
      async run(input, context) {
        const staff = requireStaffOrderAccess(context);
        const { orderId } = readInputSchema.parse(input);
        return readAuthorizedStoreOrder({
          orderId,
          authorize: ({ transaction, orderId: authorizedOrderId }) =>
            config.authorize({
              ...staff,
              transaction,
              orderId: authorizedOrderId,
            }),
        });
      },
    }),
    defineOp({
      name: "tancommerceMarkAdminOrderFulfilled",
      method: "POST",
      access: "public",
      description:
        "Complete a paid single-store order after checking the host staff grant in its transaction.",
      input: readInputSchema,
      async run(input, context) {
        const staff = requireStaffOrderFulfillmentAccess(context);
        const { orderId } = readInputSchema.parse(input);
        return markAuthorizedStoreOrderFulfilled({
          orderId,
          authorize: ({ transaction, orderId: authorizedOrderId }) =>
            config.authorize({
              ...staff,
              transaction,
              orderId: authorizedOrderId,
            }),
        });
      },
    }),
  ] as const;
}
