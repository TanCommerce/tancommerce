import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { z } from "zod";
import type { ResolveCartOwner } from "./types.ts";
import { getShopperOrder, listShopperOrders } from "./shopper-order-history.ts";

const checkoutIdSchema = z.string().regex(/^checkout-[a-f0-9]{64}$/);
const listInputSchema = z.strictObject({
  cursor: checkoutIdSchema.optional(),
  limit: z.int().min(1).max(50).default(25),
});
const detailInputSchema = z.strictObject({ orderId: checkoutIdSchema });

async function requireShopperOwner(context: CmsOpContext, resolveOwner: ResolveCartOwner) {
  const { request, session } = context;
  if (
    !request ||
    !["api", "human"].includes(context.actor) ||
    session.agent ||
    session.scope?.apiKeyId
  ) {
    throw new CmsError("A shopper session is required.", "UNAUTHORIZED");
  }
  let owner: string | null;
  try {
    owner = await resolveOwner(request);
  } catch {
    throw new CmsError("Shopper identity is unavailable.", "INTERNAL");
  }
  if (!owner?.trim()) {
    throw new CmsError("A shopper session is required.", "UNAUTHORIZED");
  }
  return owner;
}

export function shopperOrderHistoryOps(name: string, resolveOwner: ResolveCartOwner) {
  return [
    defineOp({
      name: "tancommerceListMyOrders",
      method: "GET",
      access: "public",
      description: "List order summaries for the current host-resolved shopper identity.",
      input: listInputSchema,
      async run(input, context) {
        const owner = await requireShopperOwner(context, resolveOwner);
        const data = listInputSchema.parse(input);
        return listShopperOrders(name, owner, data);
      },
    }),
    defineOp({
      name: "tancommerceGetMyOrder",
      method: "GET",
      access: "public",
      description: "Read an order after checking ownership against the current shopper identity.",
      input: detailInputSchema,
      async run(input, context) {
        const owner = await requireShopperOwner(context, resolveOwner);
        const { orderId } = detailInputSchema.parse(input);
        return getShopperOrder(name, owner, orderId);
      },
    }),
  ] as const;
}
