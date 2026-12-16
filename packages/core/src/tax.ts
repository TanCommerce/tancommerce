/** The entered line price either includes the tax or has tax added to it. */
export type TaxPriceBasis = "inclusive" | "exclusive";

export type SingleRateTaxCalculation = {
  /** Amount before tax, in integer currency minor units. */
  netAmount: number;
  /** Tax for this one rate, rounded half up to a currency minor unit. */
  taxAmount: number;
  /** Amount after tax, in integer currency minor units. */
  grossAmount: number;
};

export type RegularLineTaxCalculation = {
  /** Amount before tax, in integer currency minor units. */
  netAmount: number;
  /** Tax amounts in the same order as the supplied regular rates. */
  taxAmounts: Array<number>;
  /** Sum of the per-rate tax amounts, in integer currency minor units. */
  taxAmount: number;
  /** Amount after tax, in integer currency minor units. */
  grossAmount: number;
};

function roundRatioHalfUp(numerator: bigint, denominator: bigint): bigint {
  let rounded = numerator / denominator;
  if ((numerator % denominator) * 2n >= denominator) {
    rounded += 1n;
  }
  return rounded;
}

/**
 * Calculate ordered, non-compound tax rates for one line.
 *
 * Rates must already be selected for the line. This helper does not match addresses/classes or
 * calculate compound rates.
 */
export function calculateRegularLineTax(input: {
  priceAmount: number;
  rateBps: ReadonlyArray<number>;
  priceBasis: TaxPriceBasis;
}): RegularLineTaxCalculation {
  const { priceAmount, rateBps, priceBasis } = input;

  if (!Number.isSafeInteger(priceAmount) || priceAmount < 0) {
    throw new RangeError("Tax price must be a non-negative safe integer minor-unit amount");
  }
  if (!Array.isArray(rateBps)) {
    throw new TypeError("Tax rates must be provided as an array of basis-point rates");
  }
  const rates: Array<bigint> = [];
  for (const candidate of rateBps as Array<unknown>) {
    if (typeof candidate !== "number" || !Number.isSafeInteger(candidate) || candidate < 0) {
      throw new RangeError("Tax rate must be a non-negative safe integer number of basis points");
    }
    rates.push(BigInt(candidate));
  }
  if (priceBasis !== "inclusive" && priceBasis !== "exclusive") {
    throw new Error(`Unsupported tax price basis: ${String(priceBasis)}`);
  }
  const amount = BigInt(priceAmount);
  const totalRate = rates.reduce((total, rate) => total + rate, 0n);
  const denominator = priceBasis === "inclusive" ? 10_000n + totalRate : 10_000n;
  const taxes = rates.map((rate) => roundRatioHalfUp(amount * rate, denominator));
  const taxTotal = taxes.reduce((total, tax) => total + tax, 0n);
  const net = priceBasis === "inclusive" ? amount - taxTotal : amount;
  const gross = priceBasis === "inclusive" ? amount : amount + taxTotal;
  const result = {
    netAmount: Number(net),
    taxAmounts: taxes.map(Number),
    taxAmount: Number(taxTotal),
    grossAmount: Number(gross),
  };

  if (
    !Number.isSafeInteger(result.netAmount) ||
    !Number.isSafeInteger(result.taxAmount) ||
    !Number.isSafeInteger(result.grossAmount) ||
    result.taxAmounts.some((tax) => !Number.isSafeInteger(tax))
  ) {
    throw new RangeError("Tax calculation exceeds the safe integer minor-unit range");
  }
  return result;
}

/**
 * Calculate a single non-compound tax rate for one line.
 *
 * This helper does not match rates, apply tax classes, or model compound rates.
 */
export function calculateSingleRateTax(input: {
  priceAmount: number;
  rateBps: number;
  priceBasis: TaxPriceBasis;
}): SingleRateTaxCalculation {
  const result = calculateRegularLineTax({ ...input, rateBps: [input.rateBps] });
  return {
    netAmount: result.netAmount,
    taxAmount: result.taxAmounts[0] ?? 0,
    grossAmount: result.grossAmount,
  };
}
