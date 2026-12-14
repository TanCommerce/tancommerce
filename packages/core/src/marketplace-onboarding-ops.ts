import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import type { MarketplaceOnboardingConfig } from "./types.ts";

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const selectionSchema = z.strictObject({
  sellerId: id,
  providerId: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
  currency: z.string().regex(/^[A-Z]{3}$/),
});
const completionSchema = selectionSchema.extend({ token: z.string().regex(/^[a-f0-9]{64}$/) });
const resolvedSchema = z.strictObject({
  scope: z.strictObject({ marketplace: id, account: id, environment: z.enum(["test", "live"]) }),
  sellerSubject: id,
});

function actor(ctx: CmsOpContext) {
  const { session, request } = ctx;
  if (
    !request ||
    !["api", "human"].includes(ctx.actor) ||
    session.agent ||
    !session.isAuthenticated ||
    !session.user ||
    !session.role ||
    session.scope?.apiKeyId ||
    session.scope?.collections
  ) {
    throw new CmsError("Marketplace onboarding access is required.", "FORBIDDEN");
  }
  return { actor: session.user.id, session, request };
}

/** Opt-in staff operations; verifier and seller identity come from trusted server configuration. */
export function marketplaceOnboardingOps(config: MarketplaceOnboardingConfig) {
  async function resolve(
    input: z.infer<typeof selectionSchema>,
    context: ReturnType<typeof actor>,
    transaction: StorageOps,
    action: "begin" | "complete",
  ) {
    let raw: Awaited<ReturnType<MarketplaceOnboardingConfig["authorizeAndResolve"]>>;
    try {
      raw = await config.authorizeAndResolve({ ...input, ...context, transaction, action });
    } catch {
      throw new CmsError("Marketplace onboarding authorization is unavailable.", "INTERNAL");
    }
    const result = resolvedSchema.safeParse(raw);
    if (!result.success) {
      throw new CmsError("Marketplace onboarding access is required.", "FORBIDDEN");
    }
    return result.data;
  }
  return [
    defineOp({
      name: "tancommerceBeginSellerOnboarding",
      method: "POST",
      access: "public",
      description: "Begin an authorized seller onboarding challenge.",
      input: selectionSchema,
      async run(input, ctx) {
        const context = actor(ctx);
        const { getCheckoutStorage } = await import("./checkout-store.ts");
        const storage = await getCheckoutStorage();
        return storage.transaction(async (tx) => {
          const resolved = await resolve(input, context, tx, "begin");
          const { beginSellerOnboarding } = await import("./marketplace-onboarding.ts");
          return beginSellerOnboarding(
            {
              ...input,
              ...resolved,
              actor: context.actor,
              expiresInMs: 600_000,
            },
            tx,
          );
        });
      },
    }),
    defineOp({
      name: "tancommerceCompleteSellerOnboarding",
      method: "POST",
      access: "public",
      description: "Complete a provider-verified seller onboarding challenge.",
      input: completionSchema,
      async run(input, ctx) {
        const context = actor(ctx);
        const selection = selectionSchema.parse({
          sellerId: input.sellerId,
          providerId: input.providerId,
          currency: input.currency,
        });
        const { getCheckoutStorage } = await import("./checkout-store.ts");
        const storage = await getCheckoutStorage();
        const resolved = await storage.transaction((tx) =>
          resolve(selection, context, tx, "complete"),
        );
        const { completeSellerOnboarding } = await import("./marketplace-onboarding.ts");
        const result = await completeSellerOnboarding({
          ...selection,
          ...resolved,
          token: input.token,
          expectedActor: context.actor,
          verify: (value) => config.verify(value),
          authorizeCommit: async (tx) => {
            const current = await resolve(selection, context, tx, "complete");
            return JSON.stringify(current) === JSON.stringify(resolved);
          },
        });
        if (result.status !== "associated") {
          throw new CmsError("Seller onboarding could not be completed.", "CONFLICT");
        }
        return result;
      },
    }),
  ] as const;
}
