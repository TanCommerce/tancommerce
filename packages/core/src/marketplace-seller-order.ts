import { marketplaceSellerUnitShare } from "./marketplace-allocation.ts";
import { CmsError } from "@tanstack/cms-core";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { getCheckoutStorage, readReservation } from "./checkout-store.ts";
import { checkoutAttemptCollection, orderCollection } from "./collections/index.ts";
import { validateMarketplaceAllocationSnapshot } from "./marketplace-refund-allocation.ts";
import { hasCapturedOrderPayment } from "./order-payment-state.ts";
import { readPaystackSellerSplitObservation } from "./paystack-seller-evidence.ts";
import { readStripeSellerTransferObservation } from "./marketplace-stripe-movement.ts";
import { readFlutterwaveSellerTransferObservation } from "./marketplace-flutterwave-movement.ts";

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const quoteSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  payableAmount: z.int().nonnegative(),
  items: z.array(
    z.object({
      variantId: id,
      quantity: z.int().positive(),
      unitAmount: z.int().nonnegative(),
      currency: z.string(),
    }),
  ),
});

/** Host must lock the seller identity and grant in the provided transaction. */
export async function readMarketplaceSellerOrder(value: {
  orderId: string;
  sellerId: string;
  authorize: (input: {
    transaction: StorageOps;
    orderId: string;
    sellerId: string;
    marketplaceId: string;
  }) => boolean | Promise<boolean>;
}) {
  const orderId = id.parse(value.orderId);
  const sellerId = id.parse(value.sellerId);
  const storage = await getCheckoutStorage();
  const initial = await storage.getDocument(orderCollection.name, orderId);
  const checkoutId = id.safeParse(initial?.doc.checkoutAttemptId);
  if (!initial || initial.deletedAt || !checkoutId.success) {
    throw new CmsError("Seller order not found.", "NOT_FOUND");
  }
  return storage.transaction(async (transaction) => {
    const attempt = await transaction.getDocument(checkoutAttemptCollection.name, checkoutId.data);
    const order = await transaction.getDocument(orderCollection.name, orderId);
    if (
      !attempt ||
      attempt.deletedAt ||
      attempt.doc.marketplaceEnabled !== true ||
      attempt.doc.paymentStatus !== "paid" ||
      !order ||
      order.deletedAt ||
      order.doc.checkoutAttemptId !== checkoutId.data ||
      !hasCapturedOrderPayment(order.doc.paymentStatus)
    ) {
      throw new CmsError("Seller order not found.", "NOT_FOUND");
    }
    const identity = z.object({ marketplaceId: id }).safeParse(attempt.doc.marketplaceAllocation);
    if (!identity.success) {
      throw new CmsError("Seller order not found.", "NOT_FOUND");
    }
    let allowed: boolean;
    try {
      allowed =
        (await value.authorize({
          transaction,
          orderId,
          sellerId,
          marketplaceId: identity.data.marketplaceId,
        })) === true;
    } catch {
      throw new CmsError("Seller order authorization is unavailable.", "INTERNAL");
    }
    if (!allowed) {
      throw new CmsError("Seller order not found.", "NOT_FOUND");
    }
    let snapshot: ReturnType<typeof validateMarketplaceAllocationSnapshot>;
    try {
      snapshot = validateMarketplaceAllocationSnapshot(attempt.doc.marketplaceAllocation);
    } catch {
      throw new CmsError("Seller order is unavailable.", "CONFLICT");
    }
    const seller = snapshot.sellers.find((entry) => entry.sellerId === sellerId);
    const ownRanges = snapshot.ranges.filter((range) => range.sellerId === sellerId);
    if (!seller || ownRanges.length === 0) {
      throw new CmsError("Seller order not found.", "NOT_FOUND");
    }
    const quote = quoteSchema.safeParse(attempt.doc.quote);
    const reservation = readReservation(attempt.doc);
    if (
      !quote.success ||
      quote.data.currency !== snapshot.currency ||
      quote.data.payableAmount !== snapshot.payableAmount ||
      reservation.quote.payableAmount !== snapshot.payableAmount ||
      order.doc.amount !== snapshot.payableAmount ||
      order.doc.currency !== snapshot.currency
    ) {
      throw new CmsError("Seller order is unavailable.", "CONFLICT");
    }
    const quoteLines = new Map(quote.data.items.map((item) => [item.variantId, item]));
    if (quoteLines.size !== quote.data.items.length) {
      throw new CmsError("Seller order is unavailable.", "CONFLICT");
    }
    const lines = new Map<
      string,
      {
        lineId: string;
        quantity: number;
        unitAmount: number;
        commission: number;
        sellerShare: number;
      }
    >();
    for (const range of ownRanges) {
      const source = quoteLines.get(range.lineId);
      if (
        !source ||
        source.currency !== snapshot.currency ||
        source.unitAmount !== range.unitAmount ||
        range.end > source.quantity
      ) {
        throw new CmsError("Seller order is unavailable.", "CONFLICT");
      }
      const quantity = range.end - range.start;
      const current = lines.get(range.lineId) ?? {
        lineId: range.lineId,
        quantity: 0,
        unitAmount: range.unitAmount,
        commission: 0,
        sellerShare: 0,
      };
      current.quantity += quantity;
      current.commission += range.commission * quantity;
      current.sellerShare += marketplaceSellerUnitShare(range) * quantity;
      if (
        ![current.quantity, current.commission, current.sellerShare].every(Number.isSafeInteger)
      ) {
        throw new CmsError("Seller order is unavailable.", "CONFLICT");
      }
      lines.set(range.lineId, current);
    }
    const shippingShare = (snapshot.shippingAllocations ?? []).reduce(
      (total, parcel) => total + (parcel.sellerId === sellerId ? BigInt(parcel.amount) : 0n),
      0n,
    );
    const taxShare = (snapshot.taxAllocations ?? []).reduce(
      (total, component) =>
        total + (component.sellerId === sellerId ? BigInt(component.amount) : 0n),
      0n,
    );
    const ordered = [...lines.values()].sort((a, b) => a.lineId.localeCompare(b.lineId));
    if (
      ordered.some((line) => quoteLines.get(line.lineId)?.quantity !== line.quantity) ||
      ordered.reduce((sum, line) => sum + BigInt(line.sellerShare), shippingShare + taxShare) !==
        BigInt(seller.amount)
    ) {
      throw new CmsError("Seller order is unavailable.", "CONFLICT");
    }
    let transfer: Awaited<ReturnType<typeof readStripeSellerTransferObservation>>;
    try {
      transfer = await readStripeSellerTransferObservation({
        transaction,
        orderId,
        checkoutId: checkoutId.data,
        sellerId,
        marketplaceId: snapshot.marketplaceId,
        amount: seller.amount,
        currency: snapshot.currency,
        attempt: attempt.doc,
        order: order.doc,
      });
    } catch {
      throw new CmsError("Seller transfer observation is unavailable.", "CONFLICT");
    }
    let split: Awaited<ReturnType<typeof readPaystackSellerSplitObservation>>;
    try {
      split = await readPaystackSellerSplitObservation({
        transaction,
        checkoutId: checkoutId.data,
        sellerId,
        marketplaceId: snapshot.marketplaceId,
        amount: seller.amount,
        attempt: attempt.doc,
        order: order.doc,
      });
    } catch {
      throw new CmsError("Seller split observation is unavailable.", "CONFLICT");
    }
    let flutterwaveTransfer: Awaited<ReturnType<typeof readFlutterwaveSellerTransferObservation>>;
    try {
      flutterwaveTransfer = await readFlutterwaveSellerTransferObservation({
        transaction,
        orderId,
        checkoutId: checkoutId.data,
        sellerId,
        marketplaceId: snapshot.marketplaceId,
        amount: seller.amount,
        currency: snapshot.currency,
        attempt: attempt.doc,
        order: order.doc,
      });
    } catch {
      throw new CmsError("Seller transfer observation is unavailable.", "CONFLICT");
    }
    return {
      orderId,
      marketplaceId: snapshot.marketplaceId,
      sellerId,
      currency: snapshot.currency,
      allocationStatus: "allocated" as const,
      sellerShare: seller.amount,
      ...(snapshot.shippingAllocations ? { shippingShare: Number(shippingShare) } : null),
      ...(snapshot.taxAllocations ? { taxShare: Number(taxShare) } : null),
      lines: ordered,
      ...(transfer && { transfer }),
      ...(split && { split }),
      ...(flutterwaveTransfer && { flutterwaveTransfer }),
    };
  });
}
