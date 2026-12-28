import { requireApprovedMarketplaceApplication } from "./marketplace-seller-applications.ts";
import { createHash } from "node:crypto";
import { getMailAdapter, noopMailAdapter } from "./mail.ts";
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
    const payoutCountry = config.requireApprovedSellerApplication
      ? await requireApprovedMarketplaceApplication(
          transaction,
          result.data.scope.marketplace,
          result.data.sellerSubject,
        )
      : undefined;
    return { ...result.data, payoutCountry };
  }
  const invitation = config.invitation;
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
              scope: resolved.scope,
              sellerSubject: resolved.sellerSubject,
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
          verify: async (value) => {
            const proof = await config.verify(
              resolved.payoutCountry ? { ...value, payoutCountry: resolved.payoutCountry } : value,
            );
            return resolved.payoutCountry && proof?.country !== resolved.payoutCountry
              ? null
              : proof;
          },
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
    ...(invitation
      ? ([
          defineOp({
            name: "tancommerceInviteSellerOnboarding",
            method: "POST",
            access: "public",
            description: "Invite a seller to sign in to the marketplace seller area.",
            input: selectionSchema.extend({ requestId: z.uuid() }),
            async run({ requestId, ...selection }, ctx) {
              const context = actor(ctx);
              const portal = URL.parse(invitation.sellerPortalUrl);
              const mail = getMailAdapter();
              if (
                !portal ||
                portal.protocol !== "https:" ||
                portal.username ||
                portal.password ||
                portal.search ||
                portal.hash ||
                mail === noopMailAdapter
              ) {
                throw new CmsError("Seller invitations are unavailable.", "CONFLICT");
              }
              const { getCheckoutStorage } = await import("./checkout-store.ts");
              const storage = await getCheckoutStorage();
              const { email, scope, sellerSubject } = await storage.transaction(
                async (transaction) => {
                  const resolved = await resolve(selection, context, transaction, "begin");
                  const raw = await invitation.resolveRecipient({
                    ...context,
                    ...resolved,
                    transaction,
                    sellerId: selection.sellerId,
                  });
                  const recipient = z
                    .strictObject({ email: z.email().max(254), sellerSubject: id })
                    .safeParse(raw);
                  if (
                    !recipient.success ||
                    recipient.data.sellerSubject !== resolved.sellerSubject
                  ) {
                    throw new CmsError("Seller invitation access is required.", "FORBIDDEN");
                  }
                  return { ...resolved, email: recipient.data.email };
                },
              );
              const key = createHash("sha256")
                .update(JSON.stringify([scope, sellerSubject, selection, requestId]))
                .digest("hex");
              try {
                await mail.send({
                  to: email,
                  subject: "Your marketplace seller invitation",
                  text: `Sign in to your marketplace seller account to continue onboarding.

${portal.href}`,
                  idempotencyKey: `tancommerce-seller-invitation-${key}`,
                });
              } catch {
                throw new CmsError("Seller invitation delivery is unavailable.", "CONFLICT");
              }
              return { submitted: true as const };
            },
          }),
        ] as const)
      : []),
  ] as const;
}
