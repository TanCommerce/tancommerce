import { CmsError } from "@tanstack/cms-core";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { stripeOrderDisputeCollection } from "./collections/index.ts";

const terminalDispute = z.object({
  disputeId: z.string().regex(/^du_[a-zA-Z0-9]+$/),
  status: z.enum(["lost", "won"]),
  amount: z.int().positive().safe(),
  currency: z.string(),
  eventCreated: z.int().positive(),
  published: z.literal(false),
});

export async function readLostStripeDisputeTotal(
  transaction: Pick<StorageOps, "queryDocuments">,
  identity: {
    orderId: string;
    account: string;
    livemode: boolean;
    currency: string;
    marketplaceId?: string;
  },
) {
  const terminal = new Map<string, z.infer<typeof terminalDispute>>();
  const size = 100;
  for (let offset = 0; ; offset += size) {
    const { items } = await transaction.queryDocuments({
      collections: [stripeOrderDisputeCollection.name],
      where: [
        { field: "orderId", value: identity.orderId, scalar: true },
        { field: "stripeAccountId", value: identity.account, scalar: true },
        { field: "livemode", value: identity.livemode, scalar: true },
        { field: "status", op: "in", value: terminalDispute.shape.status.options, scalar: true },
        ...(identity.marketplaceId
          ? [{ field: "marketplaceId", value: identity.marketplaceId, scalar: true }]
          : []),
      ],
      sort: { field: "eventCreated", dir: "asc" },
      limit: size,
      offset,
    });
    for (const row of items) {
      if (row.deletedAt) {
        continue;
      }
      const parsed = terminalDispute.safeParse(row.doc);
      if (!parsed.success || parsed.data.currency !== identity.currency) {
        throw new CmsError("Stripe order dispute accounting is inconsistent.", "CONFLICT");
      }
      const next = parsed.data;
      const previous = terminal.get(next.disputeId);
      if (
        !previous ||
        next.status === "won" ||
        (previous.status === "lost" &&
          (next.eventCreated > previous.eventCreated ||
            (next.eventCreated === previous.eventCreated && next.amount > previous.amount)))
      ) {
        terminal.set(next.disputeId, next);
      }
    }
    if (items.length < size) {
      break;
    }
  }
  return [...terminal.values()].reduce(
    (total, dispute) => total + (dispute.status === "lost" ? BigInt(dispute.amount) : 0n),
    0n,
  );
}

export function readMarketplaceStripeDisputeScope(attempt: unknown) {
  const parsed = z
    .object({
      stripeAccountId: z.string().regex(/^acct_[a-zA-Z0-9]+$/),
      stripeSessionOptions: z.object({ livemode: z.boolean() }),
      marketplaceRouting: z.object({
        provider: z.literal("stripe"),
        scope: z.object({
          marketplace: z.string().min(1).max(256),
          account: z.string(),
          environment: z.enum(["test", "live"]),
        }),
      }),
    })
    .safeParse(attempt);
  if (!parsed.success) {
    return null;
  }
  const {
    stripeAccountId: account,
    stripeSessionOptions: { livemode },
    marketplaceRouting,
  } = parsed.data;
  if (
    marketplaceRouting.scope.account !== account ||
    marketplaceRouting.scope.environment !== (livemode ? "live" : "test")
  ) {
    return null;
  }
  return { account, livemode, marketplaceId: marketplaceRouting.scope.marketplace };
}

export function stripeRefundableBalance(
  amount: number,
  confirmed: bigint,
  reserved: bigint,
  lost: bigint,
) {
  const remaining = BigInt(amount) - confirmed - reserved - lost;
  return remaining > 0n ? Number(remaining) : 0;
}

export async function requireStripeBalanceForFulfillment(
  transaction: StorageOps,
  orderId: string,
  order: {
    stripePaymentIntentId?: unknown;
    amount?: unknown;
    refundedAmount?: unknown;
    currency?: unknown;
  },
  attempt: { stripeAccountId?: unknown; stripeSessionOptions?: unknown },
) {
  const payment = z
    .object({
      stripePaymentIntentId: z.string().regex(/^pi_[a-zA-Z0-9_]+$/),
      amount: z.int().positive().safe(),
      refundedAmount: z.int().nonnegative().safe().nullish(),
      currency: z.string().regex(/^[A-Z]{3}$/),
    })
    .safeParse(order);
  const scope = z
    .object({
      stripeAccountId: z.string().regex(/^acct_[a-zA-Z0-9]+$/),
      stripeSessionOptions: z.object({ livemode: z.boolean() }),
    })
    .safeParse(attempt);
  if (!payment.success || !scope.success) {
    return;
  }
  await transaction.lockCollection?.(stripeOrderDisputeCollection.name);
  const lost = await readLostStripeDisputeTotal(transaction, {
    orderId,
    account: scope.data.stripeAccountId,
    livemode: scope.data.stripeSessionOptions.livemode,
    currency: payment.data.currency,
  });
  if (
    lost > 0n &&
    stripeRefundableBalance(
      payment.data.amount,
      BigInt(payment.data.refundedAmount ?? 0),
      0n,
      lost,
    ) === 0
  ) {
    throw new CmsError(
      "A Stripe dispute loss leaves no collected balance for fulfillment.",
      "CONFLICT",
    );
  }
}
