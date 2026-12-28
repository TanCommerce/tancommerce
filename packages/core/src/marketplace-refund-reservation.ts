import { checkoutAdjustmentsSchema } from "./checkout-quote.ts";
import { matchesMarketplaceQuoteTax } from "./marketplace-allocation.ts";
import {
  readLostStripeDisputeTotal,
  readMarketplaceStripeDisputeScope,
  stripeRefundableBalance,
} from "./stripe-dispute-accounting.ts";
import { createHash, randomUUID } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import { getCheckoutStorage, readReservation } from "./checkout-store.ts";
import { hasCapturedOrderPayment } from "./order-payment-state.ts";
import {
  checkoutAttemptCollection,
  marketplaceRefundLedgerCollection,
  orderCollection,
  stripeOrderDisputeCollection,
} from "./collections/index.ts";
import {
  calculateMarketplaceRefund,
  marketplaceRefundSelectionSchema,
  validateMarketplaceAllocationSnapshot,
} from "./marketplace-refund-allocation.ts";
import { appendMarketplaceAudit } from "./marketplace-audit.ts";

const context = systemContext("reserve an authorized marketplace refund");
const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const amount = z.int().nonnegative();
const inputSchema = z.strictObject({
  orderId: id,
  requestId: z.uuid(),
  actor: id,
  exposureAcknowledged: z.boolean(),
  selection: marketplaceRefundSelectionSchema,
});
const allocationSchema = z.strictObject({
  currency: z.string().regex(/^[A-Z]{3}$/),
  amount,
  shipping: amount,
  shippingPackages: z
    .array(z.strictObject({ packageId: id, amount: z.int().positive() }))
    .max(20)
    .optional(),
  tax: amount,
  taxComponents: z
    .array(z.strictObject({ componentId: z.string().min(1).max(300), amount: z.int().positive() }))
    .max(100_000)
    .optional(),
  platformAdjustment: z.int(),
  sellers: z.array(z.strictObject({ sellerId: id, recovery: amount, commission: amount })),
  units: z.array(
    z.strictObject({
      lineId: id,
      sellerId: id.optional(),
      start: amount,
      end: amount,
      paid: amount,
      commission: amount,
      sellerShare: amount,
    }),
  ),
});
const entrySchema = z.strictObject({
  requestId: z.uuid(),
  digest: z.hash("sha256"),
  actor: id,
  exposureAcknowledged: z.boolean(),
  createdAt: amount,
  status: z.literal("reserved"),
  restocked: z.strictObject({ actor: id, at: z.int().positive() }).optional(),
  notice: z
    .strictObject({
      actor: id,
      state: z.enum(["pending", "sending", "retry", "sent"]),
      attempts: z.int().nonnegative().max(1_000_000),
      createdAt: z.int().positive(),
      nextAttemptAt: z.int().nonnegative(),
      leaseHash: z.hash("sha256").optional(),
      leaseUntil: z.int().positive().optional(),
      sentAt: z.int().positive().optional(),
    })
    .refine(
      (notice) =>
        (notice.state === "sending") ===
          (notice.leaseHash !== undefined && notice.leaseUntil !== undefined) &&
        (notice.leaseHash === undefined) === (notice.leaseUntil === undefined) &&
        (notice.state === "sent") === (notice.sentAt !== undefined),
    )
    .optional(),
  selection: marketplaceRefundSelectionSchema,
  allocation: allocationSchema,
});
export const marketplaceRefundLedgerSchema = z.strictObject({
  orderId: id,
  entries: z.array(entrySchema).max(1000),
});
const quoteSchema = z.object({
  currency: z.string(),
  payableAmount: amount,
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
      unitAmount: amount,
      currency: z.string(),
    }),
  ),
});

type Input = z.input<typeof inputSchema>;
type RefundOccupancy = {
  units: Array<{ lineId: string; start: number; end: number }>;
  shipping: number;
  shippingPackages?: Array<{ packageId: string; amount: number }>;
  taxComponents?: Array<{ componentId: string; amount: number }>;
  tax: number;
};

function normalizedAllocation(value: z.infer<typeof allocationSchema>) {
  return [
    value.currency,
    value.amount,
    value.shipping,
    ...(value.shippingPackages
      ? [value.shippingPackages.map(({ packageId, amount }) => [packageId, amount])]
      : []),
    value.tax,
    ...(value.taxComponents
      ? [value.taxComponents.map(({ componentId, amount }) => [componentId, amount])]
      : []),
    value.platformAdjustment,
    value.sellers.map((seller) => [seller.sellerId, seller.recovery, seller.commission]),
    value.units.map((unit) => [
      unit.lineId,
      unit.sellerId ?? null,
      unit.start,
      unit.end,
      unit.paid,
      unit.commission,
      unit.sellerShare,
    ]),
  ];
}

type RefundPreview = {
  status: "preview";
  amount: number;
  currency: string;
  sellerRecovery: z.infer<typeof allocationSchema>["sellers"];
  sellerRecoveryStatus: "manual_review_required" | "not_required";
  requiresExposureAcknowledgement: boolean;
  reviewToken: string;
};
type RefundReservation = {
  id: string;
  status: "reserved";
  amount: number;
  currency: string;
  duplicate: boolean;
};
async function evaluateMarketplaceRefund(
  value: Input,
  options: { mode: "preview" },
): Promise<RefundPreview>;
async function evaluateMarketplaceRefund(
  value: Input,
  options: { mode: "reserve"; expectedReview?: string },
): Promise<RefundReservation>;
async function evaluateMarketplaceRefund(
  value: Input,
  options: { mode: "preview" | "reserve"; expectedReview?: string },
): Promise<RefundPreview | RefundReservation> {
  const input = inputSchema.parse(value);
  const requestId = input.requestId.toLowerCase();
  const selection =
    input.selection.kind === "full"
      ? input.selection
      : {
          ...input.selection,
          ...(input.selection.shippingPackages
            ? {
                shippingPackages: input.selection.shippingPackages.toSorted((a, b) =>
                  a.packageId < b.packageId ? -1 : a.packageId > b.packageId ? 1 : 0,
                ),
              }
            : null),
          ...(input.selection.taxComponents
            ? {
                taxComponents: input.selection.taxComponents.toSorted((a, b) =>
                  a.componentId < b.componentId ? -1 : a.componentId > b.componentId ? 1 : 0,
                ),
              }
            : null),
          lines: [...input.selection.lines].sort((a, b) =>
            a.lineId < b.lineId ? -1 : a.lineId > b.lineId ? 1 : 0,
          ),
        };
  const digest = createHash("sha256")
    .update(JSON.stringify([input.orderId, input.actor, input.exposureAcknowledged, selection]))
    .digest("hex");
  const ledgerId = `refund-ledger-${createHash("sha256").update(input.orderId).digest("hex")}`;
  const storage = await getCheckoutStorage();
  const initial = await storage.getDocument(orderCollection.name, input.orderId);
  const attemptId = id.safeParse(initial?.doc.checkoutAttemptId);
  if (!initial || initial.deletedAt || !attemptId.success) {
    throw new CmsError("Paid marketplace order not found.", "NOT_FOUND");
  }
  return storage.transaction(async (tx) => {
    // Settlement locks attempts before orders; preserve that order here.
    const attempt = await tx.getDocument(checkoutAttemptCollection.name, attemptId.data);
    const order = await tx.getDocument(orderCollection.name, input.orderId);
    const storedLedger = await tx.getDocument(marketplaceRefundLedgerCollection.name, ledgerId);
    if (
      !attempt ||
      attempt.deletedAt ||
      !order ||
      order.deletedAt ||
      order.doc.checkoutAttemptId !== attemptId.data ||
      !hasCapturedOrderPayment(order.doc.paymentStatus) ||
      attempt.doc.paymentStatus !== "paid" ||
      attempt.doc.marketplaceEnabled !== true
    ) {
      throw new CmsError("Paid marketplace order not found.", "NOT_FOUND");
    }
    const reservation = readReservation(attempt.doc);
    const quote = quoteSchema.safeParse(attempt.doc.quote);
    if (
      !quote.success ||
      reservation.quote.payableAmount !== quote.data.payableAmount ||
      order.doc.amount !== quote.data.payableAmount ||
      order.doc.currency !== quote.data.currency
    ) {
      throw new CmsError("Marketplace payment details are inconsistent.", "CONFLICT");
    }
    let snapshot: ReturnType<typeof validateMarketplaceAllocationSnapshot>;
    try {
      snapshot = validateMarketplaceAllocationSnapshot(attempt.doc.marketplaceAllocation);
    } catch {
      throw new CmsError("Marketplace allocation is unavailable.", "CONFLICT");
    }
    const quoteLines = new Map(quote.data.items.map((line) => [line.variantId, line]));
    const allocationLines = new Map(snapshot.ranges.map((range) => [range.lineId, range]));
    if (
      quoteLines.size !== quote.data.items.length ||
      allocationLines.size !== quoteLines.size ||
      snapshot.currency !== quote.data.currency ||
      snapshot.payableAmount !== quote.data.payableAmount ||
      snapshot.shipping !== quote.data.adjustments.shipping ||
      !matchesMarketplaceQuoteTax(snapshot, quote.data.adjustments) ||
      snapshot.discounts.reduce((total, discount) => total + BigInt(discount.amount), 0n) !==
        BigInt(quote.data.adjustments.discount) ||
      [...allocationLines].some(([lineId, range]) => {
        const line = quoteLines.get(lineId);
        return (
          !line ||
          line.unitAmount !== range.unitAmount ||
          line.quantity !== range.end ||
          line.currency !== snapshot.currency
        );
      })
    ) {
      throw new CmsError("Marketplace allocation does not match the paid order.", "CONFLICT");
    }
    let ledger: z.infer<typeof marketplaceRefundLedgerSchema> = {
      orderId: input.orderId,
      entries: [],
    };
    if (storedLedger) {
      const parsed = marketplaceRefundLedgerSchema.safeParse(storedLedger.doc.ledger);
      if (
        storedLedger.deletedAt ||
        storedLedger.doc.orderId !== input.orderId ||
        !parsed.success ||
        parsed.data.orderId !== input.orderId
      ) {
        throw new CmsError("Refund ledger is unavailable.", "CONFLICT");
      }
      ledger = parsed.data;
    }
    if (ledger.entries.length * snapshot.ranges.length > 2_000_000) {
      throw new CmsError("Refund ledger requires review.", "CONFLICT");
    }
    const occupied: RefundOccupancy = { units: [], shipping: 0, tax: 0 };
    const seen = new Set<string>();
    try {
      for (const entry of ledger.entries) {
        const expectedDigest = createHash("sha256")
          .update(
            JSON.stringify([
              input.orderId,
              entry.actor,
              entry.exposureAcknowledged,
              entry.selection,
            ]),
          )
          .digest("hex");
        const rebuilt = calculateMarketplaceRefund(snapshot, occupied, entry.selection);
        if (
          entry.requestId !== entry.requestId.toLowerCase() ||
          seen.has(entry.requestId) ||
          entry.digest !== expectedDigest ||
          JSON.stringify(normalizedAllocation(entry.allocation)) !==
            JSON.stringify(normalizedAllocation(rebuilt)) ||
          (rebuilt.sellers.some((seller) => seller.recovery > 0) && !entry.exposureAcknowledged)
        ) {
          throw new Error("Inconsistent refund reservation");
        }
        seen.add(entry.requestId);
        occupied.units.push(
          ...rebuilt.units.map((unit) => ({
            lineId: unit.lineId,
            start: unit.start,
            end: unit.end,
          })),
        );
        occupied.shipping += rebuilt.shipping;
        if (rebuilt.shippingPackages) {
          const packages = new Map(
            occupied.shippingPackages?.map(({ packageId, amount }) => [packageId, amount]),
          );
          for (const { packageId, amount } of rebuilt.shippingPackages) {
            packages.set(packageId, (packages.get(packageId) ?? 0) + amount);
          }
          occupied.shippingPackages = [...packages].map(([packageId, amount]) => ({
            packageId,
            amount,
          }));
        }
        if (rebuilt.taxComponents) {
          const components = new Map(
            occupied.taxComponents?.map(({ componentId, amount }) => [componentId, amount]),
          );
          for (const { componentId, amount } of rebuilt.taxComponents) {
            components.set(componentId, (components.get(componentId) ?? 0) + amount);
          }
          occupied.taxComponents = [...components].map(([componentId, amount]) => ({
            componentId,
            amount,
          }));
        }
        occupied.tax += rebuilt.tax;
      }
    } catch {
      throw new CmsError("Refund ledger is inconsistent.", "CONFLICT");
    }
    const existing =
      options.mode === "reserve"
        ? ledger.entries.find((entry) => entry.requestId === requestId)
        : undefined;
    if (existing) {
      if (existing.digest !== digest || existing.actor !== input.actor) {
        throw new CmsError("Refund request ID was reused with different details.", "CONFLICT");
      }
      return {
        id: requestId,
        status: "reserved" as const,
        amount: existing.allocation.amount,
        currency: existing.allocation.currency,
        duplicate: true,
      };
    }
    if (ledger.entries.length >= 1000) {
      throw new CmsError("Refund ledger requires review.", "CONFLICT");
    }
    let allocation: ReturnType<typeof calculateMarketplaceRefund>;
    try {
      allocation = calculateMarketplaceRefund(snapshot, occupied, selection);
    } catch {
      throw new CmsError("Refund exceeds the remaining allocation.", "CONFLICT");
    }
    if (!allocation.units.length && !allocation.shipping && !allocation.tax) {
      throw new CmsError("No refundable units or components remain.", "CONFLICT");
    }
    const disputeScope = readMarketplaceStripeDisputeScope(attempt.doc);
    if (disputeScope?.marketplaceId === snapshot.marketplaceId) {
      if (options.mode === "reserve") {
        await tx.lockCollection?.(stripeOrderDisputeCollection.name);
      }
      const reserved = ledger.entries.reduce(
        (total, entry) => total + BigInt(entry.allocation.amount),
        0n,
      );
      const lost = await readLostStripeDisputeTotal(tx, {
        orderId: input.orderId,
        ...disputeScope,
        currency: snapshot.currency,
      });
      if (allocation.amount > stripeRefundableBalance(snapshot.payableAmount, 0n, reserved, lost)) {
        throw new CmsError(
          "The refund exceeds the marketplace payment balance after Stripe disputes.",
          "CONFLICT",
        );
      }
    }
    const reviewToken = createHash("sha256")
      .update(
        JSON.stringify([
          "marketplace-refund-review-v1",
          input.orderId,
          input.actor,
          selection,
          snapshot,
          ledger,
          order.doc._revision,
          normalizedAllocation(allocation),
        ]),
      )
      .digest("hex");
    const requiresExposureAcknowledgement = allocation.sellers.some(
      (seller) => seller.recovery > 0,
    );
    if (options.mode === "preview") {
      return {
        status: "preview" as const,
        amount: allocation.amount,
        currency: allocation.currency,
        sellerRecovery: allocation.sellers,
        sellerRecoveryStatus: requiresExposureAcknowledgement
          ? ("manual_review_required" as const)
          : ("not_required" as const),
        requiresExposureAcknowledgement,
        reviewToken,
      };
    }
    if (options.expectedReview && options.expectedReview !== reviewToken) {
      throw new CmsError("Refund review is stale. Review the selection again.", "CONFLICT");
    }
    if (requiresExposureAcknowledgement && !input.exposureAcknowledged) {
      throw new CmsError(
        "Acknowledge unrecovered seller exposure before reserving this refund.",
        "CONFLICT",
      );
    }
    const createdAt = Date.now();
    ledger.entries.push({
      requestId,
      digest,
      actor: input.actor,
      exposureAcknowledged: input.exposureAcknowledged,
      createdAt,
      status: "reserved",
      selection,
      allocation,
    });
    const expectedRevision = storedLedger
      ? z.int().positive().parse(storedLedger.doc._revision)
      : 0;
    await commitDocument(
      marketplaceRefundLedgerCollection.name,
      ledgerId,
      { orderId: input.orderId, ledger, published: false },
      { ctx: context, actor: "tancommerce-refund", expectedRevision, expectedPendingVersion: 0 },
    );
    await appendMarketplaceAudit(
      tx,
      {
        marketplaceId: snapshot.marketplaceId,
        actor: input.actor,
        action: "marketplace.refund.reserved",
        outcome: "success",
        targetType: "refund",
        targetId: requestId,
        at: createdAt,
      },
      `refund:${input.orderId}:${requestId}`,
    );
    return {
      id: requestId,
      status: "reserved" as const,
      amount: allocation.amount,
      currency: allocation.currency,
      duplicate: false,
    };
  });
}

/** Internal only: caller must authorize actor and obtain provider exposure acknowledgement. */
export async function reserveMarketplaceRefund(
  value: Input,
  options: { expectedReview?: string } = {},
) {
  return evaluateMarketplaceRefund(value, {
    mode: "reserve",
    expectedReview: options.expectedReview,
  });
}

/** Internal only: computes the same allocation without reserving or dispatching funds. */
export async function previewMarketplaceRefund(
  value: Omit<Input, "requestId" | "exposureAcknowledged">,
) {
  return evaluateMarketplaceRefund(
    { ...value, requestId: randomUUID(), exposureAcknowledged: false },
    { mode: "preview" },
  );
}
