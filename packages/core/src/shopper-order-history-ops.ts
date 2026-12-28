import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { z } from "zod";
import { requireAccountShopper } from "./shopper-account.ts";
import type { ResolveCartOwner, TanCommerceOptions } from "./types.ts";
import {
  getShopperOrder,
  listShopperOrderNotes,
  listShopperOrders,
  shopperOrderIdSchema,
} from "./shopper-order-history.ts";

const checkoutIdSchema = z.string().regex(/^checkout-[a-f0-9]{64}$/);
const listInputSchema = z.strictObject({
  cursor: shopperOrderIdSchema.optional(),
  limit: z.int().min(1).max(50).default(25),
});
const detailInputSchema = z.strictObject({ orderId: shopperOrderIdSchema });
const noteListInputSchema = z.strictObject({
  orderId: shopperOrderIdSchema,
  cursor: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z#[a-f0-9]{64}$/)
    .optional(),
  limit: z.int().min(1).max(100).optional(),
});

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

async function isAccountShopper(
  context: CmsOpContext,
  resolveKind: TanCommerceOptions["resolveShopperKind"],
) {
  if (!resolveKind || !context.request) {
    return false;
  }
  try {
    return (await resolveKind(context.request)) === "account";
  } catch {
    throw new CmsError("Shopper identity is unavailable.", "INTERNAL");
  }
}

export function shopperOrderHistoryOps(
  name: string,
  resolveOwner: ResolveCartOwner,
  resolveKind?: TanCommerceOptions["resolveShopperKind"],
) {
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
        return listShopperOrders(name, owner, data, await isAccountShopper(context, resolveKind));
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
        return getShopperOrder(name, owner, orderId, await isAccountShopper(context, resolveKind));
      },
    }),
    defineOp({
      name: "tancommerceListMyOrderNotes",
      method: "GET",
      access: "public",
      description: "List customer-visible notes after checking current shopper order ownership.",
      input: noteListInputSchema,
      async run(input, context) {
        const owner = await requireShopperOwner(context, resolveOwner);
        const data = noteListInputSchema.parse(input);
        return listShopperOrderNotes(
          name,
          owner,
          { ...data, limit: data.limit ?? 50 },
          await isAccountShopper(context, resolveKind),
        );
      },
    }),
    defineOp({
      name: "tancommerceListMyDownloads",
      method: "GET",
      access: "public",
      description:
        "List digital downloads for an order owned by the current host-resolved shopper.",
      input: z.strictObject({ orderId: checkoutIdSchema }),
      async run(input, context) {
        const owner = await requireShopperOwner(context, resolveOwner);
        const { orderId } = z.strictObject({ orderId: checkoutIdSchema }).parse(input);
        const { listOwnedDownloadGrants } = await import("./download-entitlements.ts");
        return {
          orderId,
          items: await listOwnedDownloadGrants(name, owner, orderId),
        };
      },
    }),
    defineOp({
      name: "tancommerceListMyDownloadLibrary",
      method: "GET",
      access: "public",
      description: "List downloads across the signed-in shopper's orders.",
      input: z.strictObject({ cursor: checkoutIdSchema.optional() }),
      async run({ cursor }, context) {
        const { owner } = await requireAccountShopper(context, resolveOwner, resolveKind);
        const { listShopperDownloadLibrary } = await import("./download-entitlements.ts");
        return listShopperDownloadLibrary(name, owner, cursor);
      },
    }),
  ] as const;
}
