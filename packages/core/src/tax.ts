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
  const { priceAmount, rateBps, priceBasis } = input;

  if (!Number.isSafeInteger(priceAmount) || priceAmount < 0) {
    throw new RangeError("Tax price must be a non-negative safe integer minor-unit amount");
  }
  if (!Number.isSafeInteger(rateBps) || rateBps < 0) {
    throw new RangeError("Tax rate must be a non-negative safe integer number of basis points");
  }
  if (priceBasis !== "inclusive" && priceBasis !== "exclusive") {
    throw new Error(`Unsupported tax price basis: ${String(priceBasis)}`);
  }

  const amount = BigInt(priceAmount);
  const rate = BigInt(rateBps);
  const denominator = priceBasis === "inclusive" ? 10_000n + rate : 10_000n;
  const numerator = amount * rate;
  let tax = numerator / denominator;
  if ((numerator % denominator) * 2n >= denominator) {
    tax += 1n;
  }

  const net = priceBasis === "inclusive" ? amount - tax : amount;
  const gross = priceBasis === "inclusive" ? amount : amount + tax;
  const result = { netAmount: Number(net), taxAmount: Number(tax), grossAmount: Number(gross) };

  if (Object.values(result).some((value) => !Number.isSafeInteger(value))) {
    throw new RangeError("Tax calculation exceeds the safe integer minor-unit range");
  }
  return result;
}
