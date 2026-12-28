import { CmsError } from "@tanstack/cms-core";

type HistoricalTax = {
  lines: Array<{
    variantId: string;
    taxClass: string;
    taxes: Array<{ rateId: string; amount: number }>;
  }>;
};

/** Validate and preserve exclusive historical line allocations for both import paths. */
export function buildHistoricalTaxBreakdown(
  items: Array<{ variantId: string; quantity: number; unitAmount: number }>,
  tax: HistoricalTax,
  discounts: ReadonlyMap<string, number> = new Map(),
) {
  const byVariant = new Map(tax.lines.map((line) => [line.variantId, line]));
  if (byVariant.size !== items.length || tax.lines.length !== items.length) {
    throw new CmsError("Historical tax lines do not match order items.", "CONFLICT");
  }
  let totalTax = 0n;
  const lines = items.map((item) => {
    const line = byVariant.get(item.variantId);
    if (!line || new Set(line.taxes.map((entry) => entry.rateId)).size !== line.taxes.length) {
      throw new CmsError("Historical tax allocation is invalid.", "CONFLICT");
    }
    const net =
      BigInt(item.quantity) * BigInt(item.unitAmount) - BigInt(discounts.get(item.variantId) ?? 0);
    const amount = line.taxes.reduce((sum, entry) => sum + BigInt(entry.amount), 0n);
    if (net < 0n || net + amount > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new CmsError("Historical tax exceeds supported bounds.", "CONFLICT");
    }
    totalTax += amount;
    return {
      ...line,
      amount: Number(net),
      netAmount: Number(net),
      taxAmount: Number(amount),
      grossAmount: Number(net + amount),
    };
  });
  if (totalTax === 0n || totalTax > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new CmsError("Historical tax exceeds supported bounds.", "CONFLICT");
  }
  return {
    priceBasis: "exclusive" as const,
    lines,
    shipping: {
      taxClass: null,
      amount: 0,
      netAmount: 0,
      taxes: [],
      taxAmount: 0,
      grossAmount: 0,
    },
    taxAmount: Number(totalTax),
  };
}
