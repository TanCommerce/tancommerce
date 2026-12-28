import type { StorageAdapter } from "@tanstack/cms-core/server";
import { z } from "zod";
import { cartCollection } from "./collections/index.ts";
import { putTransactionalDocument } from "./transactional-document.ts";

type Transaction = Parameters<Parameters<StorageAdapter["transaction"]>[0]>[0];

/** Clear only the unchanged cart that was confirmed for this successfully paid order. */
export async function clearConfirmedCart(
  tx: Transaction,
  attempt: { cartKey?: unknown; cartRevision?: unknown },
): Promise<boolean> {
  const key = z
    .string()
    .regex(/^cart-[a-f0-9]{64}$/)
    .safeParse(attempt.cartKey);
  const revision = z.int().positive().safe().safeParse(attempt.cartRevision);
  if (!key.success || !revision.success) {
    return false;
  }
  const cart = await tx.getDocument(cartCollection.name, key.data);
  if (
    !cart ||
    cart.deletedAt ||
    cart.doc._revision !== revision.data ||
    (await tx.getPendingFor(cartCollection.name, key.data))
  ) {
    return false;
  }
  await putTransactionalDocument({
    tx,
    collection: cartCollection.name,
    id: key.data,
    title: key.data,
    existing: cart,
    expectedRevision: revision.data,
    document: {
      items: [],
      ...(cart.doc.selectedCurrency ? { selectedCurrency: cart.doc.selectedCurrency } : null),
      couponCode: "",
      couponCodes: [],
      checkoutDestination: null,
      billingDestination: null,
      shippingMethodId: "",
      published: false,
    },
  });
  return true;
}
