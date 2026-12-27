import { checkoutAdjustmentsSchema } from "./checkout-quote.ts";
import { matchesMarketplaceQuoteTax } from "./marketplace-allocation.ts";
import { createHash } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { getCheckoutStorage, readReservation } from "./checkout-store.ts";
import { canFulfillPaidOrder, hasCapturedOrderPayment } from "./order-payment-state.ts";
import {
  checkoutAttemptCollection,
  marketplaceFulfillmentLedgerCollection,
  orderCollection,
} from "./collections/index.ts";
import { validateMarketplaceAllocationSnapshot } from "./marketplace-refund-allocation.ts";
import { appendMarketplaceAudit } from "./marketplace-audit.ts";

const context = systemContext("record marketplace fulfillment and transfer claims");
const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const units = z
  .array(z.strictObject({ lineId: id, quantity: z.int().positive() }))
  .min(1)
  .max(100_000);
const base = { sellerId: id, revision: z.int().nonnegative(), at: z.int().nonnegative() };
const eventSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...base, kind: z.literal("fulfilled"), actor: id, evidenceRevision: id, units }),
  z.strictObject({ ...base, kind: z.literal("revoked"), actor: id }),
  z.strictObject({
    ...base,
    kind: z.literal("claimed"),
    movementId: z.string().regex(/^movement-[a-f0-9]{64}$/),
  }),
]);
const ledgerSchema = z.strictObject({ orderId: id, events: z.array(eventSchema).max(1000) });
const identitySchema = z.strictObject({ orderId: id, sellerId: id });
const recordSchema = identitySchema.extend({
  actor: id,
  expectedRevision: z.int().nonnegative(),
  evidenceRevision: id,
  units,
});
const revokeSchema = identitySchema.extend({ actor: id, expectedRevision: z.int().positive() });
const quoteSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  payableAmount: z.int().nonnegative(),
  adjustments: checkoutAdjustmentsSchema.pick({
    shipping: true,
    discount: true,
    tax: true,
    taxBreakdown: true,
  }),
  items: z.array(
    z.object({
      variantId: id,
      quantity: z.int().positive(),
      unitAmount: z.int().nonnegative(),
      currency: z.string(),
    }),
  ),
});
type Event = z.infer<typeof eventSchema>;
type State = {
  revision: number;
  fulfilled: boolean;
  claimed: boolean;
  reconciliationRequired: boolean;
};

function movementId(orderId: string, sellerId: string) {
  return `movement-${createHash("sha256")
    .update(JSON.stringify([orderId, sellerId]))
    .digest("hex")}`;
}

/** All entry points are internal. Host operations must authenticate staff and supply trusted evidence. */
async function update<T>(
  orderId: string,
  action: (
    state: Map<string, State>,
    expectedUnits: Map<string, Array<{ lineId: string; quantity: number }>>,
    paymentStatus: unknown,
  ) => { event?: Event; result: T },
  transaction?: StorageOps,
): Promise<T> {
  const storage = await getCheckoutStorage();
  const initial = transaction
    ? await transaction.getDocument(orderCollection.name, orderId)
    : await storage.getDocument(orderCollection.name, orderId);
  const attemptId = id.safeParse(initial?.doc.checkoutAttemptId);
  if (!initial || initial.deletedAt || !attemptId.success) {
    throw new CmsError("Paid marketplace order not found.", "NOT_FOUND");
  }
  const ledgerId = `fulfillment-ledger-${createHash("sha256").update(orderId).digest("hex")}`;
  const apply = async (tx: StorageOps) => {
    const attempt = await tx.getDocument(checkoutAttemptCollection.name, attemptId.data);
    const order = await tx.getDocument(orderCollection.name, orderId);
    const row = await tx.getDocument(marketplaceFulfillmentLedgerCollection.name, ledgerId);
    if (
      !attempt ||
      attempt.deletedAt ||
      !order ||
      order.deletedAt ||
      order.doc.checkoutAttemptId !== attemptId.data ||
      attempt.doc.marketplaceEnabled !== true ||
      attempt.doc.paymentStatus !== "paid" ||
      !hasCapturedOrderPayment(order.doc.paymentStatus)
    ) {
      throw new CmsError("Paid marketplace order not found.", "NOT_FOUND");
    }
    const reservation = readReservation(attempt.doc);
    const quote = quoteSchema.safeParse(attempt.doc.quote);
    let snapshot: ReturnType<typeof validateMarketplaceAllocationSnapshot>;
    try {
      snapshot = validateMarketplaceAllocationSnapshot(attempt.doc.marketplaceAllocation);
    } catch {
      throw new CmsError("Marketplace allocation is unavailable.", "CONFLICT");
    }
    const quoteLines = new Map(
      quote.success ? quote.data.items.map((line) => [line.variantId, line]) : [],
    );
    const allocationLines = new Map(snapshot.ranges.map((range) => [range.lineId, range]));
    if (
      !quote.success ||
      snapshot.routing !== "fulfillment" ||
      quoteLines.size !== quote.data.items.length ||
      allocationLines.size !== quoteLines.size ||
      snapshot.currency !== quote.data.currency ||
      snapshot.payableAmount !== quote.data.payableAmount ||
      reservation.quote.payableAmount !== quote.data.payableAmount ||
      order.doc.amount !== quote.data.payableAmount ||
      order.doc.currency !== quote.data.currency ||
      snapshot.shipping !== quote.data.adjustments.shipping ||
      !matchesMarketplaceQuoteTax(snapshot, quote.data.adjustments) ||
      snapshot.discounts.reduce((total, discount) => total + BigInt(discount.amount), 0n) !==
        BigInt(quote.data.adjustments.discount) ||
      [...allocationLines].some(([lineId, range]) => {
        const line = quoteLines.get(lineId);
        return (
          !line ||
          line.quantity !== range.end ||
          line.unitAmount !== range.unitAmount ||
          line.currency !== snapshot.currency
        );
      })
    ) {
      throw new CmsError("Marketplace allocation does not match the paid order.", "CONFLICT");
    }
    const expectedUnits = new Map<string, Array<{ lineId: string; quantity: number }>>();
    for (const [lineId, range] of allocationLines) {
      if (!range.sellerId) {
        continue;
      }
      const sellerUnits = expectedUnits.get(range.sellerId) ?? [];
      sellerUnits.push({ lineId, quantity: range.end });
      expectedUnits.set(range.sellerId, sellerUnits);
    }
    for (const value of expectedUnits.values()) {
      value.sort((a, b) => (a.lineId < b.lineId ? -1 : a.lineId > b.lineId ? 1 : 0));
    }
    let ledger: z.infer<typeof ledgerSchema> = { orderId, events: [] };
    if (row) {
      const parsed = ledgerSchema.safeParse(row.doc.ledger);
      if (
        row.deletedAt ||
        row.doc.orderId !== orderId ||
        !parsed.success ||
        parsed.data.orderId !== orderId
      ) {
        throw new CmsError("Fulfillment ledger is unavailable.", "CONFLICT");
      }
      ledger = parsed.data;
    }
    if (ledger.events.length * allocationLines.size > 2_000_000) {
      throw new CmsError("Fulfillment ledger requires review.", "CONFLICT");
    }
    const state = new Map<string, State>();
    for (const event of ledger.events) {
      const sellerUnits = expectedUnits.get(event.sellerId);
      const current = state.get(event.sellerId) ?? {
        revision: 0,
        fulfilled: false,
        claimed: false,
        reconciliationRequired: false,
      };
      if (!sellerUnits) {
        throw new CmsError("Fulfillment ledger is inconsistent.", "CONFLICT");
      }
      if (event.kind === "fulfilled") {
        if (
          current.claimed ||
          event.revision !== current.revision + 1 ||
          JSON.stringify(event.units) !== JSON.stringify(sellerUnits)
        ) {
          throw new CmsError("Fulfillment ledger is inconsistent.", "CONFLICT");
        }
        current.revision = event.revision;
        current.fulfilled = true;
      } else if (event.kind === "revoked") {
        if (!current.fulfilled || event.revision !== current.revision + 1) {
          throw new CmsError("Fulfillment ledger is inconsistent.", "CONFLICT");
        }
        current.revision = event.revision;
        current.fulfilled = false;
        current.reconciliationRequired = current.claimed;
      } else {
        if (
          !current.fulfilled ||
          current.claimed ||
          event.revision !== current.revision ||
          event.movementId !== movementId(orderId, event.sellerId)
        ) {
          throw new CmsError("Fulfillment ledger is inconsistent.", "CONFLICT");
        }
        current.claimed = true;
      }
      state.set(event.sellerId, current);
    }
    const outcome = action(state, expectedUnits, order.doc.paymentStatus);
    if (outcome.event) {
      if (
        ledger.events.length >= 1000 ||
        (ledger.events.length + 1) * allocationLines.size > 2_000_000
      ) {
        throw new CmsError("Fulfillment ledger requires review.", "CONFLICT");
      }
      ledger.events.push(outcome.event);
      await commitDocument(
        marketplaceFulfillmentLedgerCollection.name,
        ledgerId,
        { orderId, ledger, published: false },
        {
          ctx: context,
          actor: "tancommerce-fulfillment",
          expectedRevision: row ? z.int().positive().parse(row.doc._revision) : 0,
          expectedPendingVersion: 0,
        },
      );
      const action =
        outcome.event.kind === "fulfilled"
          ? "marketplace.fulfillment.recorded"
          : outcome.event.kind === "revoked"
            ? "marketplace.fulfillment.revoked"
            : "marketplace.transfer.claimed";
      await appendMarketplaceAudit(
        tx,
        {
          marketplaceId: snapshot.marketplaceId,
          actor: "actor" in outcome.event ? outcome.event.actor : "tancommerce-fulfillment",
          action,
          outcome: "success",
          targetType: outcome.event.kind === "claimed" ? "transfer" : "order",
          targetId: outcome.event.kind === "claimed" ? outcome.event.movementId : orderId,
          sellerId: outcome.event.sellerId,
          at: outcome.event.at,
        },
        `fulfillment:${orderId}:${outcome.event.sellerId}:${outcome.event.revision}:${outcome.event.kind}`,
      );
    }
    return outcome.result;
  };
  return transaction ? apply(transaction) : storage.transaction(apply);
}

export async function recordMarketplaceFulfillment(
  value: z.input<typeof recordSchema>,
  transaction?: StorageOps,
) {
  const input = recordSchema.parse(value);
  const normalized = [...input.units].sort((a, b) =>
    a.lineId < b.lineId ? -1 : a.lineId > b.lineId ? 1 : 0,
  );
  return update(
    input.orderId,
    (state, expectedUnits, paymentStatus) => {
      if (!canFulfillPaidOrder(paymentStatus)) {
        throw new CmsError("Fully refunded orders cannot be fulfilled.", "CONFLICT");
      }
      const current = state.get(input.sellerId) ?? {
        revision: 0,
        fulfilled: false,
        claimed: false,
        reconciliationRequired: false,
      };
      if (
        current.claimed ||
        current.revision !== input.expectedRevision ||
        JSON.stringify(normalized) !== JSON.stringify(expectedUnits.get(input.sellerId))
      ) {
        throw new CmsError("Fulfillment evidence is inconsistent.", "CONFLICT");
      }
      const revision = current.revision + 1;
      return {
        event: {
          kind: "fulfilled",
          sellerId: input.sellerId,
          revision,
          actor: input.actor,
          evidenceRevision: input.evidenceRevision,
          units: normalized,
          at: Date.now(),
        },
        result: { status: "fulfilled" as const, revision },
      };
    },
    transaction,
  );
}

export async function revokeMarketplaceFulfillment(
  value: z.input<typeof revokeSchema>,
  transaction?: StorageOps,
) {
  const input = revokeSchema.parse(value);
  return update(
    input.orderId,
    (state) => {
      const current = state.get(input.sellerId);
      if (!current?.fulfilled || current.revision !== input.expectedRevision) {
        throw new CmsError("Fulfillment evidence is inconsistent.", "CONFLICT");
      }
      const revision = current.revision + 1;
      return {
        event: {
          kind: "revoked",
          sellerId: input.sellerId,
          revision,
          actor: input.actor,
          at: Date.now(),
        },
        result: { status: "revoked" as const, revision, reconciliationRequired: current.claimed },
      };
    },
    transaction,
  );
}

/** A claim is local only: caller must independently verify seller eligibility before any provider request. */
export async function claimMarketplaceDispatch(value: z.input<typeof identitySchema>) {
  const input = identitySchema.parse(value);
  return update(input.orderId, dispatchAction(input));
}

/** Reuse a caller transaction so fulfillment claim and seller movement intent commit atomically. */
export async function claimMarketplaceDispatchInTransaction(
  transaction: StorageOps,
  value: z.input<typeof identitySchema>,
) {
  const input = identitySchema.parse(value);
  return update(input.orderId, dispatchAction(input), transaction);
}

function dispatchAction(input: z.infer<typeof identitySchema>): (
  state: Map<string, State>,
  expectedUnits: Map<string, Array<{ lineId: string; quantity: number }>>,
  paymentStatus: unknown,
) => {
  event?: Event;
  result: { status: "ineligible" | "already_claimed" } | { status: "claimed"; movementId: string };
} {
  return (
    state: Map<string, State>,
    _expectedUnits: Map<string, Array<{ lineId: string; quantity: number }>>,
    paymentStatus: unknown,
  ) => {
    if (!canFulfillPaidOrder(paymentStatus)) {
      return { result: { status: "ineligible" as const } };
    }
    const current = state.get(input.sellerId);
    if (!current?.fulfilled || current.reconciliationRequired) {
      return { result: { status: "ineligible" as const } };
    }
    if (current.claimed) {
      return { result: { status: "already_claimed" as const } };
    }
    const claim = movementId(input.orderId, input.sellerId);
    return {
      event: {
        kind: "claimed",
        sellerId: input.sellerId,
        revision: current.revision,
        movementId: claim,
        at: Date.now(),
      },
      result: { status: "claimed" as const, movementId: claim },
    };
  };
}
