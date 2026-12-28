import { CmsError } from "@tanstack/cms-core";
import { z } from "zod";
import { orderRefundComponentsSchema } from "./order-refund-components.ts";

const idSchema = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const amountSchema = z.int().nonnegative().safe();
const snapshotItemSchema = z.strictObject({
  variantId: idSchema,
  quantity: z.int().positive().safe(),
  unitCostAmount: amountSchema.nullable(),
});
export const orderCostSnapshotSchema = z
  .strictObject({
    version: z.literal(1),
    currency: z.string().regex(/^[A-Z]{3}$/),
    items: z.array(snapshotItemSchema).max(500),
  })
  .superRefine((snapshot, context) => {
    if (new Set(snapshot.items.map(({ variantId }) => variantId)).size !== snapshot.items.length) {
      context.addIssue({ code: "custom", message: "Order cost snapshot lines are duplicated." });
    }
  });

type CatalogDocument = Readonly<{ id: string; doc: unknown }>;
type CostableOrderItem = Readonly<{ variantId: string; quantity: number }>;
const variantCostDocumentSchema = z.object({
  product: idSchema.optional(),
  currency: z.string().optional(),
  costOverrideEnabled: z.boolean().optional(),
  costCents: z.unknown().optional(),
});
const productCostDocumentSchema = z.object({ costCents: z.unknown().optional() });

function costAmount(value: unknown, defaultWhenUnset: boolean): number | null {
  if (value === undefined || value === null || value === "") {
    return defaultWhenUnset ? 0 : null;
  }
  const parsed = amountSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function addSafe(left: number, right: number) {
  const result = BigInt(left) + BigInt(right);
  if (result > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new CmsError("Order cost snapshot exceeds the supported amount range.", "CONFLICT");
  }
  return Number(result);
}

function multiplySafe(left: number, right: number) {
  const result = BigInt(left) * BigInt(right);
  if (result > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new CmsError("Order cost snapshot exceeds the supported amount range.", "CONFLICT");
  }
  return Number(result);
}

/** Snapshot staff-only product costs while the checkout's trusted catalog reads are locked. */
export function buildOrderCostSnapshot(input: {
  currency: string;
  items: ReadonlyArray<CostableOrderItem>;
  variants: ReadonlyArray<CatalogDocument>;
  products: ReadonlyArray<CatalogDocument>;
}) {
  const currency = z
    .string()
    .regex(/^[A-Z]{3}$/)
    .parse(input.currency);
  const items = z
    .array(z.object({ variantId: idSchema, quantity: z.int().positive().safe() }))
    .max(500)
    .parse(input.items);
  const variants = new Map(
    input.variants.map((row) => [row.id, variantCostDocumentSchema.parse(row.doc)]),
  );
  const products = new Map(
    input.products.map((row) => [row.id, productCostDocumentSchema.parse(row.doc)]),
  );
  const seen = new Set<string>();
  const snapshotItems = items.map(({ variantId, quantity }) => {
    if (seen.has(variantId)) {
      throw new CmsError("Order cost snapshot lines are duplicated.", "CONFLICT");
    }
    seen.add(variantId);
    const variant = variants.get(variantId);
    const productId = variant?.product;
    const product = productId ? products.get(productId) : undefined;
    const unitCostAmount =
      variant?.currency && variant.currency !== currency
        ? null
        : variant?.costOverrideEnabled === true
          ? costAmount(variant.costCents, false)
          : product
            ? costAmount(product.costCents, true)
            : null;
    return { variantId, quantity, unitCostAmount };
  });
  return orderCostSnapshotSchema.parse({ version: 1, currency, items: snapshotItems });
}

/** Copy only the trusted checkout-time cost value onto matching persisted order lines. */
export function attachOrderCostSnapshot<T extends CostableOrderItem>(
  items: ReadonlyArray<T>,
  value: unknown,
  currency: string,
) {
  if (value === undefined || value === null) {
    return items.map((item) => ({ ...item }));
  }
  const snapshot = orderCostSnapshotSchema.safeParse(value);
  if (!snapshot.success || snapshot.data.currency !== currency) {
    throw new CmsError("Order cost snapshot is unavailable.", "CONFLICT");
  }
  const snapshotItems = new Map(snapshot.data.items.map((item) => [item.variantId, item]));
  const seen = new Set<string>();
  return items.map((item) => {
    const saved = snapshotItems.get(item.variantId);
    if (!saved || saved.quantity !== item.quantity || seen.has(item.variantId)) {
      throw new CmsError(
        "Order cost snapshot does not match its confirmed order lines.",
        "CONFLICT",
      );
    }
    seen.add(item.variantId);
    return { ...item, unitCostAmount: saved.unitCostAmount };
  });
}

const orderLineSchema = z.object({
  variantId: idSchema,
  quantity: z.int().positive().safe(),
  backorderedQuantity: z.int().positive().safe().optional(),
  unitAmount: amountSchema,
  unitCostAmount: amountSchema.nullable().optional(),
});
const refundLedgerForCostsSchema = z.object({
  orderId: idSchema,
  entries: z
    .array(
      z.object({
        status: z.enum(["recorded", "provider_pending", "provider_unknown", "provider_failed"]),
        components: orderRefundComponentsSchema.optional(),
      }),
    )
    .max(1000),
});

/** Calculate private order COGS after recorded, item-specific refunds. */
export function summarizeOrderCosts(input: {
  orderId: string;
  items: unknown;
  refundLedger?: unknown;
}) {
  const orderId = idSchema.parse(input.orderId);
  const items = z.array(orderLineSchema).max(500).safeParse(input.items);
  if (
    !items.success ||
    new Set(items.data.map(({ variantId }) => variantId)).size !== items.data.length
  ) {
    throw new CmsError("Order cost snapshot is unavailable.", "CONFLICT");
  }
  if (items.data.every((item) => item.unitCostAmount === undefined)) {
    return {
      costTotal: null,
      refundedCostTotal: null,
      items: items.data.map((item) => ({
        variantId: item.variantId,
        quantity: item.quantity,
        unitAmount: item.unitAmount,
        unitCostAmount: null,
        refundedQuantity: 0,
        costAmount: null,
        refundedCostAmount: null,
      })),
    };
  }
  const ledgerValue = input.refundLedger ?? { orderId, entries: [] };
  const ledger = refundLedgerForCostsSchema.safeParse(ledgerValue);
  if (!ledger.success || ledger.data.orderId !== orderId) {
    throw new CmsError("Order cost refund history is unavailable.", "CONFLICT");
  }
  const refundedQuantities = new Map<string, number>();
  for (const entry of ledger.data.entries) {
    if (entry.status !== "recorded") {
      continue;
    }
    for (const item of entry.components?.items ?? []) {
      refundedQuantities.set(
        item.variantId,
        addSafe(refundedQuantities.get(item.variantId) ?? 0, item.quantity),
      );
    }
  }
  const itemIds = new Set(items.data.map(({ variantId }) => variantId));
  if ([...refundedQuantities.keys()].some((variantId) => !itemIds.has(variantId))) {
    throw new CmsError("Order cost refund history does not match its order lines.", "CONFLICT");
  }

  let costTotal = 0;
  let costTotalKnown = true;
  let refundedCostTotal = 0;
  let refundedCostTotalKnown = true;
  const resultItems = items.data.map((item) => {
    const refundedQuantity = refundedQuantities.get(item.variantId) ?? 0;
    if (refundedQuantity > item.quantity) {
      throw new CmsError("Order cost refund quantity exceeds its order line.", "CONFLICT");
    }
    const unitCostAmount = item.unitCostAmount ?? null;
    const refundedCostAmount =
      unitCostAmount === null ? null : multiplySafe(unitCostAmount, refundedQuantity);
    const costAmount =
      unitCostAmount === null
        ? null
        : multiplySafe(unitCostAmount, item.quantity - refundedQuantity);
    if (costAmount === null) {
      costTotalKnown = false;
    } else {
      costTotal = addSafe(costTotal, costAmount);
    }
    if (refundedCostAmount === null && refundedQuantity > 0) {
      refundedCostTotalKnown = false;
    } else if (refundedCostAmount !== null) {
      refundedCostTotal = addSafe(refundedCostTotal, refundedCostAmount);
    }
    return {
      variantId: item.variantId,
      quantity: item.quantity,
      unitAmount: item.unitAmount,
      unitCostAmount,
      refundedQuantity,
      costAmount,
      refundedCostAmount,
    };
  });
  return {
    costTotal: costTotalKnown ? costTotal : null,
    refundedCostTotal: refundedCostTotalKnown ? refundedCostTotal : null,
    items: resultItems,
  };
}
