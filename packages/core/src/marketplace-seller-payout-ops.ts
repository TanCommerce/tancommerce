import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsSession } from "@tanstack/cms-core";
import { z } from "zod";
import { getCheckoutStorage } from "./checkout-store.ts";
import { getStripeSellerPayoutRecipient } from "./marketplace-onboarding.ts";
import type { MarketplaceSellerViewConfig } from "./types.ts";
import { listStripeConnectedPayouts } from "./payment-provider/stripe-payout.ts";

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const accessSchema = z.strictObject({
  scope: z.strictObject({
    marketplace: id,
    account: id,
    environment: z.enum(["test", "live"]),
  }),
  sellerSubject: id,
  currency: z.string().regex(/^[A-Z]{3}$/),
});
const inputSchema = z.strictObject({
  cursor: z
    .string()
    .regex(/^po_[a-zA-Z0-9]+$/)
    .optional(),
  limit: z.int().min(1).max(100).optional(),
});

async function resolveSellerId(
  config: MarketplaceSellerViewConfig,
  session: CmsSession,
  request: Request,
) {
  if (!config.resolveSellerId) {
    throw new CmsError("Seller payout access is required.", "FORBIDDEN");
  }
  let resolved: string | null;
  try {
    resolved = await config.resolveSellerId({ session, request });
  } catch {
    throw new CmsError("Seller payout access is unavailable.", "INTERNAL");
  }
  const sellerId = id.safeParse(resolved);
  if (!sellerId.success) {
    throw new CmsError("Seller payout access is required.", "FORBIDDEN");
  }
  return sellerId.data;
}

function requireSellerActor(ctx: { actor: string; request?: Request; session: CmsSession }) {
  const { actor, request, session } = ctx;
  if (
    !request ||
    !["api", "human"].includes(actor) ||
    session.agent ||
    !session.isAuthenticated ||
    !session.user ||
    !session.role ||
    session.scope?.apiKeyId ||
    (session.scope?.collections && !session.scope.collections.includes("order"))
  ) {
    throw new CmsError("Seller payout access is required.", "FORBIDDEN");
  }
  return { request, session };
}

/** Seller-scoped read-only Stripe payout observations. */
export function marketplaceSellerPayoutOps(config: MarketplaceSellerViewConfig) {
  const resolveAccess = config.resolvePayoutAccess;
  if (!resolveAccess) {
    return [] as const;
  }
  return [
    defineOp({
      name: "tancommerceListSellerPayouts",
      method: "GET",
      access: "public",
      description:
        "Read the current seller's connected-account payout statuses from Stripe without exposing provider destination details.",
      input: inputSchema,
      async run(input, ctx) {
        const { request, session } = requireSellerActor(ctx);
        const sellerId = await resolveSellerId(config, session, request);
        const data = inputSchema.parse(input);
        const storage = await getCheckoutStorage();
        let initial:
          | { status: "denied" }
          | { status: "unavailable" }
          | {
              status: "ready";
              scope: z.infer<typeof accessSchema>["scope"];
              sellerSubject: string;
              currency: string;
              recipientId: string;
            };
        try {
          initial = await storage.transaction(async (transaction) => {
            let raw: Awaited<ReturnType<typeof resolveAccess>>;
            try {
              raw = await resolveAccess({ session, request, transaction, sellerId });
            } catch {
              return { status: "unavailable" as const };
            }
            if (raw === null) {
              return { status: "denied" as const };
            }
            const access = accessSchema.safeParse(raw);
            if (!access.success) {
              return { status: "unavailable" as const };
            }
            const association = await getStripeSellerPayoutRecipient(transaction, {
              ...access.data,
              sellerId,
            });
            if (!association) {
              return { status: "unavailable" as const };
            }
            return {
              status: "ready" as const,
              ...access.data,
              recipientId: association.recipientId,
            };
          });
        } catch {
          throw new CmsError("Seller payout access is unavailable.", "INTERNAL");
        }
        if (initial.status === "denied") {
          throw new CmsError("Seller payout access is required.", "FORBIDDEN");
        }
        if (initial.status !== "ready") {
          return { status: "unavailable" as const };
        }
        const secretKey = process.env.STRIPE_SECRET_KEY?.trim();
        if (!secretKey) {
          return { status: "unavailable" as const };
        }
        const observed = await listStripeConnectedPayouts({
          scope: initial.scope,
          secretKey,
          recipientId: initial.recipientId,
          limit: data.limit ?? 25,
          ...(data.cursor ? { startingAfter: data.cursor } : null),
        });
        if (observed.status !== "observed") {
          return observed;
        }

        let stillAuthorized: boolean;
        try {
          stillAuthorized = await storage.transaction(async (transaction) => {
            let raw: Awaited<ReturnType<typeof resolveAccess>>;
            try {
              raw = await resolveAccess({ session, request, transaction, sellerId });
            } catch {
              return false;
            }
            const access = accessSchema.safeParse(raw);
            if (
              !access.success ||
              access.data.sellerSubject !== initial.sellerSubject ||
              access.data.currency !== initial.currency ||
              JSON.stringify(access.data.scope) !== JSON.stringify(initial.scope)
            ) {
              return false;
            }
            const association = await getStripeSellerPayoutRecipient(transaction, {
              ...access.data,
              sellerId,
            });
            return association?.recipientId === initial.recipientId;
          });
        } catch {
          stillAuthorized = false;
        }
        return stillAuthorized ? observed : { status: "unavailable" as const };
      },
    }),
  ] as const;
}
