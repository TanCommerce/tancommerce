import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { z } from "zod";
import type { MarketplaceFulfillmentConfig } from "./types.ts";

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const inputSchema = z.strictObject({
  orderId: id,
  sellerId: id,
  expectedRevision: z.int().nonnegative(),
});

/** No agent or MCP exposure is enabled; host grant is required even for administrators. */
export function marketplaceFulfillmentOps(config: MarketplaceFulfillmentConfig) {
  async function perform(
    input: z.infer<typeof inputSchema>,
    ctx: CmsOpContext,
    action: "record" | "revoke",
  ) {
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
      throw new CmsError("Marketplace fulfillment access is required.", "FORBIDDEN");
    }
    const { getCheckoutStorage } = await import("./checkout-store.ts");
    const storage = await getCheckoutStorage();
    return storage.transaction(async (transaction) => {
      let allowed: boolean;
      try {
        allowed = await config.authorize({
          session,
          request,
          transaction,
          orderId: input.orderId,
          sellerId: input.sellerId,
          action,
        });
      } catch {
        throw new CmsError("Marketplace fulfillment authorization is unavailable.", "INTERNAL");
      }
      if (allowed !== true) {
        throw new CmsError("Marketplace fulfillment access is required.", "FORBIDDEN");
      }
      const { recordMarketplaceFulfillment, revokeMarketplaceFulfillment } =
        await import("./marketplace-fulfillment.ts");
      if (action === "revoke") {
        return revokeMarketplaceFulfillment({ ...input, actor: session.user!.id }, transaction);
      }
      let evidence: Awaited<ReturnType<MarketplaceFulfillmentConfig["resolveEvidence"]>>;
      try {
        evidence = await config.resolveEvidence({
          transaction,
          orderId: input.orderId,
          sellerId: input.sellerId,
        });
      } catch {
        throw new CmsError("Marketplace fulfillment evidence is unavailable.", "INTERNAL");
      }
      if (!evidence) {
        throw new CmsError("Marketplace fulfillment evidence is unavailable.", "CONFLICT");
      }
      return recordMarketplaceFulfillment(
        {
          ...input,
          actor: session.user!.id,
          evidenceRevision: evidence.evidenceRevision,
          units: evidence.units,
        },
        transaction,
      );
    });
  }
  return [
    defineOp({
      name: "tancommerceRecordSellerFulfillment",
      method: "POST",
      access: "public",
      description: "Record host-verified fulfillment for an authorized seller order.",
      input: inputSchema,
      async run(input, ctx) {
        return perform(input, ctx, "record");
      },
    }),
    defineOp({
      name: "tancommerceRevokeSellerFulfillment",
      method: "POST",
      access: "public",
      description: "Revoke an authorized seller fulfillment record.",
      input: inputSchema,
      async run(input, ctx) {
        return perform(input, ctx, "revoke");
      },
    }),
  ] as const;
}
