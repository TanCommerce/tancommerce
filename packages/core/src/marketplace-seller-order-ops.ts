import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsSession } from "@tanstack/cms-core";
import { z } from "zod";
import type { MarketplaceSellerViewConfig } from "./types.ts";

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const inputSchema = z.strictObject({ orderId: id, sellerId: id.optional() });
const listSchema = z.strictObject({
  sellerId: id.optional(),
  cursor: z.string().min(1).max(1024).optional(),
  limit: z.int().min(1).max(100).optional(),
});

/** Seller identity is verified by the host, not by the caller's submitted seller ID. */
export function marketplaceSellerOrderOps(config: MarketplaceSellerViewConfig) {
  async function resolveSellerId(
    requested: string | undefined,
    session: CmsSession,
    request: Request,
  ) {
    if (config.resolveSellerId) {
      let resolved: string | null;
      try {
        resolved = await config.resolveSellerId({ session, request });
      } catch {
        throw new CmsError("Seller order access is unavailable.", "INTERNAL");
      }
      const sellerId = id.safeParse(resolved);
      if (!sellerId.success || (requested !== undefined && requested !== sellerId.data)) {
        throw new CmsError("Seller order access is required.", "FORBIDDEN");
      }
      return sellerId.data;
    }
    if (!requested) {
      throw new CmsError("Seller order access is required.", "FORBIDDEN");
    }
    return requested;
  }
  return [
    defineOp({
      name: "tancommerceGetSellerOrder",
      method: "GET",
      access: "public",
      description:
        "Read only the authorized seller's allocation and lines for a marketplace order.",
      input: inputSchema,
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
          throw new CmsError("Seller order access is required.", "FORBIDDEN");
        }
        const data = inputSchema.parse(input);
        const sellerId = await resolveSellerId(data.sellerId, session, request);
        const { readMarketplaceSellerOrder } = await import("./marketplace-seller-order.ts");
        return readMarketplaceSellerOrder({
          orderId: data.orderId,
          sellerId,
          authorize: (value) => config.authorize({ ...value, session, request }),
        });
      },
    }),
    defineOp({
      name: "tancommerceListSellerOrders",
      method: "GET",
      access: "public",
      description: "List orders discoverable by the authorized seller.",
      input: listSchema,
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
          throw new CmsError("Seller order access is required.", "FORBIDDEN");
        }
        if (!config.listAuthorizedOrders) {
          throw new CmsError("Seller order discovery is not configured.", "NOT_CONFIGURED");
        }
        const data = listSchema.parse(input);
        const sellerId = await resolveSellerId(data.sellerId, session, request);
        const limit = data.limit ?? 25;
        let page: { orderIds: Array<string>; nextCursor: string | null };
        try {
          page = z
            .strictObject({
              orderIds: z.array(id).max(limit),
              nextCursor: z.string().min(1).max(1024).nullable(),
            })
            .parse(
              await config.listAuthorizedOrders({
                session,
                request,
                sellerId,
                cursor: data.cursor,
                limit,
              }),
            );
        } catch {
          throw new CmsError("Seller order discovery is unavailable.", "INTERNAL");
        }
        if (new Set(page.orderIds).size !== page.orderIds.length) {
          throw new CmsError("Seller order page is invalid.", "CONFLICT");
        }
        const { readMarketplaceSellerOrder } = await import("./marketplace-seller-order.ts");
        const items = [];
        for (const orderId of page.orderIds) {
          try {
            items.push(
              await readMarketplaceSellerOrder({
                orderId,
                sellerId,
                authorize: (value) => config.authorize({ ...value, session, request }),
              }),
            );
          } catch (error) {
            if (!(error instanceof CmsError) || error.code !== "NOT_FOUND") {
              throw error;
            }
          }
        }
        return { items, nextCursor: page.nextCursor };
      },
    }),
  ] as const;
}
