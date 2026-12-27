import { CmsError } from "@tanstack/cms-core";
import { z } from "zod";

const idSchema = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const amountSchema = z.int().nonnegative().safe();
const taxEntrySchema = z.strictObject({
  rateId: z.union([idSchema, z.int().positive().safe()]),
  amount: amountSchema,
});

const refundComponentSchema = z
  .strictObject({
    amount: z.int().positive().safe(),
    taxAmount: amountSchema,
    taxes: z.array(taxEntrySchema).max(100),
  })
  .refine(
    (component) =>
      component.taxAmount <= component.amount &&
      component.taxes.reduce((total, tax) => total + BigInt(tax.amount), 0n) ===
        BigInt(component.taxAmount),
    "Refund component tax does not match its amount.",
  );

export const orderRefundComponentsSchema = z
  .strictObject({
    items: z
      .array(
        refundComponentSchema.extend({
          variantId: idSchema,
          quantity: z.int().positive().safe(),
        }),
      )
      .max(500),
    shipping: refundComponentSchema.optional(),
    fees: z
      .array(
        refundComponentSchema.extend({
          id: idSchema,
        }),
      )
      .max(100),
  })
  .superRefine((components, context) => {
    const itemIds = new Set(components.items.map(({ variantId }) => variantId));
    const feeIds = new Set(components.fees.map(({ id }) => id));
    if (
      itemIds.size !== components.items.length ||
      feeIds.size !== components.fees.length ||
      (components.items.length === 0 && !components.shipping && components.fees.length === 0)
    ) {
      context.addIssue({ code: "custom", message: "Refund components are duplicated or empty." });
    }
  });

export const orderRefundComponentSelectionSchema = z
  .strictObject({
    items: z
      .array(
        z.strictObject({
          variantId: idSchema,
          quantity: z.int().positive().safe().optional(),
        }),
      )
      .max(500),
    shipping: z.boolean(),
    fees: z.array(idSchema).max(100),
    shippingAmount: z.int().positive().safe().optional(),
    feeAmounts: z
      .array(z.strictObject({ id: idSchema, amount: z.int().positive().safe() }))
      .max(100)
      .optional(),
  })
  .superRefine((selection, context) => {
    const itemIds = new Set(selection.items.map(({ variantId }) => variantId));
    const feeIds = new Set(selection.fees);
    if (
      itemIds.size !== selection.items.length ||
      feeIds.size !== selection.fees.length ||
      (selection.shippingAmount !== undefined && !selection.shipping) ||
      new Set(selection.feeAmounts?.map(({ id }) => id)).size !==
        (selection.feeAmounts?.length ?? 0) ||
      selection.feeAmounts?.some(({ id }) => !feeIds.has(id)) ||
      (selection.items.length === 0 && !selection.shipping && selection.fees.length === 0)
    ) {
      context.addIssue({ code: "custom", message: "Choose at least one unique refund component." });
    }
  });

export type OrderRefundComponents = z.infer<typeof orderRefundComponentsSchema>;

type RefundEntry = {
  amount: number;
  status: "recorded" | "provider_pending" | "provider_unknown" | "provider_failed";
  components?: OrderRefundComponents;
};

type SourceItem = {
  variantId: string;
  quantity: number;
  amount: number;
  taxAmount: number;
  taxes: Array<z.infer<typeof taxEntrySchema>>;
};
type SourceComponent = {
  amount: number;
  taxAmount: number;
  taxes: Array<z.infer<typeof taxEntrySchema>>;
};
type SourceRefundComponents = {
  items: Array<SourceItem>;
  shipping?: SourceComponent;
  fees: Array<SourceComponent & { id: string; name: string }>;
};
type AccumulatedComponent = {
  amount: number;
  taxAmount: number;
  taxes: Map<string, number>;
};
type ItemRefundHistory = AccumulatedComponent & {
  quantity: number;
  entries: Array<{ quantity: number; amount: number }>;
};

const selectedOrderItemSchema = z.object({
  variantId: idSchema,
  quantity: z.int().positive().safe(),
  unitAmount: amountSchema,
});
const quoteItemSchema = z.object({
  variantId: idSchema,
  quantity: z.int().positive().safe(),
  lineSubtotal: amountSchema.optional(),
});
const couponSchema = z.object({
  discount: amountSchema,
  lineDiscounts: z.array(z.object({ variantId: idSchema, amount: amountSchema })).optional(),
});
const checkoutTaxBreakdownSchema = z.object({
  priceBasis: z.enum(["exclusive", "inclusive"]).optional(),
  lines: z.array(
    z.object({
      variantId: idSchema,
      baseTaxAmount: amountSchema.optional(),
      amount: amountSchema,
      netAmount: amountSchema,
      taxes: z.array(taxEntrySchema).max(100),
      taxAmount: amountSchema,
      grossAmount: amountSchema,
    }),
  ),
  shipping: z.object({
    amount: amountSchema,
    netAmount: amountSchema,
    taxes: z.array(taxEntrySchema).max(100),
    taxAmount: amountSchema,
    grossAmount: amountSchema,
  }),
  taxAmount: amountSchema,
});
const checkoutFeeSchema = z.object({
  id: idSchema,
  name: z.string().trim().min(1).max(160),
  amount: amountSchema,
  taxAmount: amountSchema,
  taxes: z.array(taxEntrySchema).max(100),
  grossAmount: amountSchema,
});
const quoteSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  payableAmount: amountSchema,
  items: z.array(quoteItemSchema).max(500),
  adjustments: z
    .object({
      shipping: amountSchema.optional(),
      discount: amountSchema.optional(),
      tax: amountSchema.optional(),
      taxBreakdown: checkoutTaxBreakdownSchema.optional(),
      fees: z.array(checkoutFeeSchema).max(100).optional(),
    })
    .optional(),
  coupon: couponSchema.optional(),
  coupons: z.array(couponSchema).max(100).optional(),
});

function activeEntries(entries: ReadonlyArray<RefundEntry>) {
  return entries.filter((entry) =>
    ["recorded", "provider_pending", "provider_unknown"].includes(entry.status),
  );
}

function sum(values: ReadonlyArray<number>) {
  const total = values.reduce((current, value) => current + BigInt(value), 0n);
  return total <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(total) : null;
}

function roundRatio(amount: number, numerator: number, denominator: number) {
  if (
    !Number.isSafeInteger(amount) ||
    amount < 0 ||
    !Number.isSafeInteger(numerator) ||
    numerator < 0 ||
    !Number.isSafeInteger(denominator) ||
    denominator <= 0
  ) {
    return null;
  }
  const divisor = BigInt(denominator);
  const rounded = (BigInt(amount) * BigInt(numerator) * 2n + divisor) / (divisor * 2n);
  return rounded <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(rounded) : null;
}

function readTaxEntries(value: ReadonlyArray<z.infer<typeof taxEntrySchema>>) {
  const ids = new Set<string>();
  for (const tax of value) {
    const id = String(tax.rateId);
    if (ids.has(id)) {
      return null;
    }
    ids.add(id);
  }
  return value.map((tax) => ({ ...tax }));
}

function validTaxRow(
  row: {
    amount: number;
    netAmount: number;
    baseTaxAmount?: number;
    taxes: ReadonlyArray<z.infer<typeof taxEntrySchema>>;
    taxAmount: number;
    grossAmount: number;
  },
  priceBasis: "exclusive" | "inclusive",
) {
  const taxTotal = row.taxes.reduce((total, tax) => total + BigInt(tax.amount), 0n);
  const netAndTax = BigInt(row.netAmount) + BigInt(row.taxAmount);
  const validBasisAmount =
    priceBasis === "inclusive"
      ? row.baseTaxAmount === undefined
        ? row.amount === row.grossAmount
        : row.baseTaxAmount <= row.amount &&
          BigInt(row.amount) - BigInt(row.baseTaxAmount) === BigInt(row.netAmount)
      : row.amount === row.netAmount;
  return (
    validBasisAmount &&
    taxTotal === BigInt(row.taxAmount) &&
    netAndTax <= BigInt(Number.MAX_SAFE_INTEGER) &&
    row.grossAmount === Number(netAndTax)
  );
}

function accumulateRefundComponent(
  target: AccumulatedComponent,
  component: {
    amount: number;
    taxAmount: number;
    taxes: Array<z.infer<typeof taxEntrySchema>>;
  },
) {
  target.amount += component.amount;
  target.taxAmount += component.taxAmount;
  for (const tax of component.taxes) {
    const key = String(tax.rateId);
    target.taxes.set(key, (target.taxes.get(key) ?? 0) + tax.amount);
  }
}

function readSource(input: {
  quote: unknown;
  orderItems: unknown;
  orderAmount: number;
  currency: string;
}): SourceRefundComponents | null {
  const quoteResult = quoteSchema.safeParse(input.quote);
  const orderItemsResult = z.array(selectedOrderItemSchema).max(500).safeParse(input.orderItems);
  if (
    !quoteResult.success ||
    !orderItemsResult.success ||
    !Number.isSafeInteger(input.orderAmount) ||
    input.orderAmount < 0 ||
    quoteResult.data.currency !== input.currency ||
    quoteResult.data.payableAmount !== input.orderAmount
  ) {
    return null;
  }
  const orderItems = new Map(orderItemsResult.data.map((item) => [item.variantId, item]));
  const quoteItems = new Map(quoteResult.data.items.map((item) => [item.variantId, item]));
  if (
    quoteItems.size !== quoteResult.data.items.length ||
    orderItems.size !== orderItemsResult.data.length ||
    orderItems.size !== quoteItems.size
  ) {
    return null;
  }
  const adjustments = quoteResult.data.adjustments;
  const shippingAmount = adjustments?.shipping ?? 0;
  const discount = adjustments?.discount ?? 0;
  const taxAmount = adjustments?.tax ?? 0;
  const fees = adjustments?.fees ?? [];
  const feeIds = new Set(fees.map(({ id }) => id));
  if (feeIds.size !== fees.length) {
    return null;
  }

  const couponSummary = quoteResult.data.coupon;
  const coupons = quoteResult.data.coupons ?? [];
  const couponDiscount =
    couponSummary?.discount ?? sum(coupons.map(({ discount: value }) => value));
  if (couponDiscount === null || discount !== couponDiscount) {
    return null;
  }
  const discountsByVariant = new Map<string, number>();
  const couponLines =
    couponSummary?.lineDiscounts ?? coupons.flatMap((coupon) => coupon.lineDiscounts ?? []);
  for (const line of couponLines) {
    const next = (discountsByVariant.get(line.variantId) ?? 0) + line.amount;
    if (!Number.isSafeInteger(next)) {
      return null;
    }
    discountsByVariant.set(line.variantId, next);
  }
  if (
    sum([...discountsByVariant.values()]) !== couponDiscount ||
    [...discountsByVariant.keys()].some((variantId) => !quoteItems.has(variantId))
  ) {
    return null;
  }

  const taxBreakdown = adjustments?.taxBreakdown;
  const priceBasis = taxBreakdown?.priceBasis ?? "exclusive";
  if (taxBreakdown && taxBreakdown.taxAmount !== taxAmount) {
    return null;
  }
  if (!taxBreakdown && (taxAmount > 0 || fees.some((fee) => fee.taxAmount > 0))) {
    return null;
  }
  const taxLines = new Map((taxBreakdown?.lines ?? []).map((line) => [line.variantId, line]));
  if (
    taxBreakdown &&
    (taxLines.size !== quoteItems.size ||
      taxLines.size !== taxBreakdown.lines.length ||
      [...quoteItems.keys()].some((variantId) => !taxLines.has(variantId)))
  ) {
    return null;
  }

  const items: Array<SourceItem> = [];
  for (const [variantId, quoteItem] of quoteItems) {
    const orderItem = orderItems.get(variantId);
    if (!orderItem || orderItem.quantity !== quoteItem.quantity) {
      return null;
    }
    const lineSubtotal = quoteItem.lineSubtotal ?? orderItem.unitAmount * orderItem.quantity;
    if (!Number.isSafeInteger(lineSubtotal) || lineSubtotal < 0) {
      return null;
    }
    const line = taxLines.get(variantId);
    const netAmount = lineSubtotal - (discountsByVariant.get(variantId) ?? 0);
    const amount = line ? line.grossAmount : netAmount;
    const taxes = line ? readTaxEntries(line.taxes) : [];
    const lineTaxAmount = line?.taxAmount ?? 0;
    if (
      amount < 0 ||
      (line && line.amount !== netAmount) ||
      (line && !validTaxRow(line, priceBasis)) ||
      !taxes
    ) {
      return null;
    }
    items.push({
      variantId,
      quantity: quoteItem.quantity,
      amount,
      taxAmount: lineTaxAmount,
      taxes,
    });
  }

  const shippingTaxEntries = taxBreakdown ? readTaxEntries(taxBreakdown.shipping.taxes) : [];
  const shipping =
    shippingAmount > 0 || (taxBreakdown?.shipping.taxAmount ?? 0) > 0
      ? {
          amount: taxBreakdown?.shipping.grossAmount ?? shippingAmount,
          taxAmount: taxBreakdown?.shipping.taxAmount ?? 0,
          taxes: shippingTaxEntries ?? [],
        }
      : undefined;
  if (
    taxBreakdown &&
    (taxBreakdown.shipping.amount !== shippingAmount ||
      !validTaxRow(taxBreakdown.shipping, "exclusive") ||
      taxBreakdown.lines.reduce((total, line) => total + BigInt(line.taxAmount), 0n) +
        BigInt(taxBreakdown.shipping.taxAmount) +
        fees.reduce((total, fee) => total + BigInt(fee.taxAmount), 0n) !==
        BigInt(taxAmount))
  ) {
    return null;
  }
  if (taxBreakdown && !shippingTaxEntries) {
    return null;
  }

  const sourceFees: SourceRefundComponents["fees"] = [];
  for (const fee of fees) {
    const taxes = readTaxEntries(fee.taxes);
    if (
      !taxes ||
      fee.grossAmount !== fee.amount + fee.taxAmount ||
      taxes.reduce((total, tax) => total + BigInt(tax.amount), 0n) !== BigInt(fee.taxAmount)
    ) {
      return null;
    }
    sourceFees.push({
      id: fee.id,
      name: fee.name,
      amount: fee.grossAmount,
      taxAmount: fee.taxAmount,
      taxes,
    });
  }
  const total = sum([
    ...items.map(({ amount }) => amount),
    ...(shipping ? [shipping.amount] : []),
    ...sourceFees.map(({ amount }) => amount),
  ]);
  if (total !== input.orderAmount) {
    return null;
  }
  return { items, ...(shipping ? { shipping } : null), fees: sourceFees };
}

function activeComponents(entries: ReadonlyArray<RefundEntry>) {
  const active = activeEntries(entries);
  const allocated = active.filter((entry) => entry.components);
  if (allocated.length > 0 && allocated.length !== active.length) {
    throw new CmsError("Refund ledger mixes allocated and amount-only refunds.", "CONFLICT");
  }
  for (const entry of allocated) {
    const components = entry.components;
    const total = components
      ? sum([
          ...components.items.map(({ amount }) => amount),
          ...(components.shipping ? [components.shipping.amount] : []),
          ...components.fees.map(({ amount }) => amount),
        ])
      : null;
    if (total === null || total !== entry.amount) {
      throw new CmsError("Refund component history does not match its ledger amount.", "CONFLICT");
    }
  }
  return allocated.flatMap((entry) => (entry.components ? [entry.components] : []));
}

function remainingSource(source: SourceRefundComponents, entries: ReadonlyArray<RefundEntry>) {
  const allocated = activeComponents(entries);
  const itemRefunds = new Map<string, ItemRefundHistory>();
  const feeRefunds = new Map<string, AccumulatedComponent>();
  let shippingRefund: AccumulatedComponent | undefined;
  for (const components of allocated) {
    for (const item of components.items) {
      const previous = itemRefunds.get(item.variantId) ?? {
        quantity: 0,
        amount: 0,
        taxAmount: 0,
        taxes: new Map<string, number>(),
        entries: [],
      };
      previous.quantity += item.quantity;
      previous.entries.push({ quantity: item.quantity, amount: item.amount });
      accumulateRefundComponent(previous, item);
      itemRefunds.set(item.variantId, previous);
    }
    if (components.shipping) {
      shippingRefund ??= { amount: 0, taxAmount: 0, taxes: new Map() };
      accumulateRefundComponent(shippingRefund, components.shipping);
    }
    for (const fee of components.fees) {
      const previous = feeRefunds.get(fee.id) ?? { amount: 0, taxAmount: 0, taxes: new Map() };
      accumulateRefundComponent(previous, fee);
      feeRefunds.set(fee.id, previous);
    }
  }

  for (const item of source.items) {
    const refunded = itemRefunds.get(item.variantId);
    const taxRateIds = new Set(item.taxes.map(({ rateId }) => String(rateId)));
    if (
      refunded &&
      (refunded.quantity > item.quantity ||
        refunded.amount > item.amount ||
        refunded.taxAmount > item.taxAmount ||
        [...refunded.taxes.keys()].some((id) => !taxRateIds.has(id)))
    ) {
      throw new CmsError("Refund component history exceeds the order snapshot.", "CONFLICT");
    }
  }
  const remainingItems = source.items.flatMap((item) => {
    const refunded = itemRefunds.get(item.variantId);
    const quantity = item.quantity - (refunded?.quantity ?? 0);
    const amount = item.amount - (refunded?.amount ?? 0);
    const taxAmount = item.taxAmount - (refunded?.taxAmount ?? 0);
    if (quantity <= 0 || amount <= 0) {
      return [];
    }
    const taxes = item.taxes.map((tax) => ({
      ...tax,
      amount: tax.amount - (refunded?.taxes.get(String(tax.rateId)) ?? 0),
    }));
    if (taxes.some(({ amount: tax }) => tax < 0)) {
      throw new CmsError("Refund component history exceeds its tax snapshot.", "CONFLICT");
    }
    return [{ ...item, quantity, amount, taxAmount, taxes }];
  });

  const remainingShipping = source.shipping
    ? {
        ...source.shipping,
        amount: source.shipping.amount - (shippingRefund?.amount ?? 0),
        taxAmount: source.shipping.taxAmount - (shippingRefund?.taxAmount ?? 0),
        taxes: source.shipping.taxes.map((tax) => ({
          ...tax,
          amount: tax.amount - (shippingRefund?.taxes.get(String(tax.rateId)) ?? 0),
        })),
      }
    : undefined;
  if (
    shippingRefund &&
    (!source.shipping ||
      shippingRefund.amount > source.shipping.amount ||
      shippingRefund.taxAmount > source.shipping.taxAmount ||
      [...shippingRefund.taxes.keys()].some(
        (id) => !source.shipping?.taxes.some((tax) => String(tax.rateId) === id),
      ))
  ) {
    throw new CmsError("Refund component history exceeds the shipping snapshot.", "CONFLICT");
  }
  const remainingFees = source.fees.flatMap((fee) => {
    const refunded = feeRefunds.get(fee.id);
    const amount = fee.amount - (refunded?.amount ?? 0);
    const taxAmount = fee.taxAmount - (refunded?.taxAmount ?? 0);
    const taxes = fee.taxes.map((tax) => ({
      ...tax,
      amount: tax.amount - (refunded?.taxes.get(String(tax.rateId)) ?? 0),
    }));
    if (
      amount < 0 ||
      taxAmount < 0 ||
      taxes.some(({ amount: tax }) => tax < 0) ||
      [...(refunded?.taxes.keys() ?? [])].some(
        (id) => !fee.taxes.some((tax) => String(tax.rateId) === id),
      )
    ) {
      throw new CmsError("Refund component history exceeds the order snapshot.", "CONFLICT");
    }
    return amount > 0 ? [{ ...fee, amount, taxAmount, taxes }] : [];
  });
  if (
    (remainingShipping &&
      (remainingShipping.amount < 0 ||
        remainingShipping.taxAmount < 0 ||
        remainingShipping.taxes.some(({ amount }) => amount < 0))) ||
    [...feeRefunds.keys()].some((id) => !source.fees.some((fee) => fee.id === id)) ||
    [...itemRefunds.keys()].some((id) => !source.items.some((item) => item.variantId === id))
  ) {
    throw new CmsError("Refund component history exceeds the order snapshot.", "CONFLICT");
  }
  return {
    items: remainingItems,
    ...(remainingShipping && remainingShipping.amount > 0 ? { shipping: remainingShipping } : null),
    fees: remainingFees,
    itemRefunds,
  };
}

function activeUnallocatedEntries(entries: ReadonlyArray<RefundEntry>) {
  return activeEntries(entries).some((entry) => !entry.components);
}

function itemHistoryMatchesQuantityPricing(sourceItem: SourceItem, history?: ItemRefundHistory) {
  return (
    !history ||
    history.entries.every(({ quantity, amount }) => {
      const expectedAmount = roundRatio(sourceItem.amount, quantity, sourceItem.quantity);
      return quantity > 0 && expectedAmount === amount;
    })
  );
}

export function readOrderRefundComponentOptions(input: {
  quote: unknown;
  orderItems: unknown;
  orderAmount: number;
  currency: string;
  entries: ReadonlyArray<RefundEntry>;
}) {
  if (activeUnallocatedEntries(input.entries)) {
    return null;
  }
  const source = readSource(input);
  if (!source) {
    return null;
  }
  try {
    const remaining = remainingSource(source, input.entries);
    return {
      required: activeComponents(input.entries).length > 0,
      items: remaining.items.map(({ variantId, quantity, amount, taxAmount }) => {
        const original = source.items.find((item) => item.variantId === variantId);
        if (!original) {
          throw new CmsError(
            "Refund component details are unavailable for this order.",
            "CONFLICT",
          );
        }
        return {
          variantId,
          quantity,
          amount,
          taxAmount,
          sourceQuantity: original.quantity,
          sourceAmount: original.amount,
          closeRoundingResidue: itemHistoryMatchesQuantityPricing(
            original,
            remaining.itemRefunds.get(variantId),
          ),
        };
      }),
      ...(remaining.shipping
        ? {
            shipping: {
              amount: remaining.shipping.amount,
              taxAmount: remaining.shipping.taxAmount,
            },
          }
        : null),
      fees: remaining.fees.map(({ id, name, amount, taxAmount }) => ({
        id,
        name,
        amount,
        taxAmount,
      })),
    };
  } catch {
    return null;
  }
}

/** Allocate a requested gross amount against the remaining saved tax buckets. */
function allocateMonetaryComponent(component: SourceComponent, requested?: number) {
  const amount = requested ?? component.amount;
  if (amount <= 0 || amount > component.amount) {
    throw new CmsError("Selected amount exceeds the remaining refundable component.", "CONFLICT");
  }
  if (amount === component.amount) {
    return { amount, taxAmount: component.taxAmount, taxes: component.taxes };
  }
  const taxAmount = roundRatio(component.taxAmount, amount, component.amount);
  if (taxAmount === null || taxAmount > amount) {
    throw new CmsError("Selected component tax cannot be allocated.", "CONFLICT");
  }
  const divisor = BigInt(component.amount);
  const buckets = component.taxes.map((tax, index) => {
    const product = BigInt(tax.amount) * BigInt(amount);
    return { ...tax, index, amount: Number(product / divisor), remainder: product % divisor };
  });
  let residue = taxAmount - buckets.reduce((total, tax) => total + tax.amount, 0);
  for (const bucket of [...buckets].sort((a, b) =>
    a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1,
  )) {
    if (residue <= 0) {
      break;
    }
    bucket.amount++;
    residue--;
  }
  if (residue !== 0) {
    throw new CmsError("Selected component tax cannot be allocated.", "CONFLICT");
  }
  return {
    amount,
    taxAmount,
    taxes: buckets.map(({ rateId, amount: tax }) => ({ rateId, amount: tax })),
  };
}

export function resolveOrderRefundComponents(input: {
  selection: unknown;
  quote: unknown;
  orderItems: unknown;
  orderAmount: number;
  currency: string;
  amount: number;
  entries: ReadonlyArray<RefundEntry>;
}): OrderRefundComponents {
  const selection = orderRefundComponentSelectionSchema.parse(input.selection);
  if (activeUnallocatedEntries(input.entries)) {
    throw new CmsError(
      "Existing amount-only refunds cannot be allocated to order components.",
      "CONFLICT",
    );
  }
  const source = readSource(input);
  if (!source) {
    throw new CmsError("Refund component details are unavailable for this order.", "CONFLICT");
  }
  const remaining = remainingSource(source, input.entries);
  const remainingItems = new Map(remaining.items.map((item) => [item.variantId, item]));
  const remainingFees = new Map(remaining.fees.map((fee) => [fee.id, fee]));
  const items = selection.items.map(({ variantId, quantity: selectedQuantity }) => {
    const item = remainingItems.get(variantId);
    if (!item) {
      throw new CmsError("A selected order item is no longer refundable.", "CONFLICT");
    }
    const sourceItem = source.items.find((candidate) => candidate.variantId === variantId);
    if (!sourceItem) {
      throw new CmsError("A selected order item is unavailable in the order snapshot.", "CONFLICT");
    }
    const quantity = selectedQuantity ?? item.quantity;
    if (quantity > item.quantity) {
      throw new CmsError(
        "Selected item quantity exceeds its remaining refundable quantity.",
        "CONFLICT",
      );
    }
    const computedAmount = roundRatio(sourceItem.amount, quantity, sourceItem.quantity);
    if (computedAmount === null) {
      throw new CmsError("Selected item refund amount exceeds supported bounds.", "CONFLICT");
    }
    const history = remaining.itemRefunds.get(variantId);
    const historyMatchesQuantities = itemHistoryMatchesQuantityPricing(sourceItem, history);
    let amount = Math.min(computedAmount, item.amount);
    if (quantity === item.quantity && computedAmount < item.amount && historyMatchesQuantities) {
      amount = item.amount;
    }
    if (amount <= 0) {
      throw new CmsError(
        "Selected item quantity does not produce a refundable amount.",
        "CONFLICT",
      );
    }
    const remainingTaxes = new Map(item.taxes.map((tax) => [String(tax.rateId), tax.amount]));
    const taxes = sourceItem.taxes.map((tax) => {
      const taxAmount = roundRatio(tax.amount, amount, sourceItem.amount);
      const availableTax = remainingTaxes.get(String(tax.rateId));
      if (taxAmount === null || availableTax === undefined || taxAmount > availableTax) {
        throw new CmsError(
          "Selected item quantity exceeds its remaining refundable tax.",
          "CONFLICT",
        );
      }
      return { ...tax, amount: taxAmount };
    });
    const taxAmount = sum(taxes.map((tax) => tax.amount));
    if (taxAmount === null || taxAmount > amount) {
      throw new CmsError("Selected item tax exceeds its refund amount.", "CONFLICT");
    }
    return {
      variantId,
      quantity,
      amount,
      taxAmount,
      taxes,
    };
  });
  const availableShipping = selection.shipping ? remaining.shipping : undefined;
  if (selection.shipping && !availableShipping) {
    throw new CmsError("Shipping is no longer refundable for this order.", "CONFLICT");
  }
  const shipping = availableShipping
    ? allocateMonetaryComponent(availableShipping, selection.shippingAmount)
    : undefined;
  const feeAmounts = new Map(selection.feeAmounts?.map(({ id, amount }) => [id, amount]));
  const fees = selection.fees.map((id) => {
    const fee = remainingFees.get(id);
    if (!fee) {
      throw new CmsError("A selected fee is no longer refundable.", "CONFLICT");
    }
    return { id, ...allocateMonetaryComponent(fee, feeAmounts.get(id)) };
  });
  const components = orderRefundComponentsSchema.parse({
    items,
    ...(shipping ? { shipping } : null),
    fees,
  });
  const total = sum([
    ...components.items.map(({ amount }) => amount),
    ...(components.shipping ? [components.shipping.amount] : []),
    ...components.fees.map(({ amount }) => amount),
  ]);
  if (total === null || total !== input.amount) {
    throw new CmsError("Refund amount must equal the selected order components.", "CONFLICT");
  }
  return components;
}
