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

export type LineTaxCalculation = {
  /** Amount before tax, in integer currency minor units. */
  netAmount: number;
  /** Tax amounts in the same order as the supplied rates. */
  taxAmounts: Array<number>;
  /** Sum of the per-rate tax amounts, in integer currency minor units. */
  taxAmount: number;
  /** Amount after tax, in integer currency minor units. */
  grossAmount: number;
};

export type RegularLineTaxCalculation = LineTaxCalculation;

/** A tax rate already selected for a line, in the order supplied by the caller. */
export type LineTaxRate = Readonly<{
  rateBps: number;
  compound: boolean;
}>;

type TaxRatio = { numerator: bigint; denominator: bigint };
type NormalizedLineTaxRate = { rateBps: bigint; compound: boolean };

function greatestCommonDivisor(left: bigint, right: bigint): bigint {
  let dividend = left < 0n ? -left : left;
  let divisor = right < 0n ? -right : right;
  while (divisor !== 0n) {
    const remainder = dividend % divisor;
    dividend = divisor;
    divisor = remainder;
  }
  return dividend === 0n ? 1n : dividend;
}

function taxRatio(numerator: bigint, denominator = 1n): TaxRatio {
  const common = greatestCommonDivisor(numerator, denominator);
  return { numerator: numerator / common, denominator: denominator / common };
}

function addTaxRatios(left: TaxRatio, right: TaxRatio): TaxRatio {
  const common = greatestCommonDivisor(left.denominator, right.denominator);
  const leftScale = right.denominator / common;
  const rightScale = left.denominator / common;
  return taxRatio(
    left.numerator * leftScale + right.numerator * rightScale,
    left.denominator * leftScale,
  );
}

function subtractTaxRatios(left: TaxRatio, right: TaxRatio): TaxRatio {
  const common = greatestCommonDivisor(left.denominator, right.denominator);
  const leftScale = right.denominator / common;
  const rightScale = left.denominator / common;
  return taxRatio(
    left.numerator * leftScale - right.numerator * rightScale,
    left.denominator * leftScale,
  );
}

function calculateRateRatio(base: TaxRatio, rateBps: bigint, denominator: bigint): TaxRatio {
  return taxRatio(base.numerator * rateBps, base.denominator * denominator);
}

function roundRatioHalfUp(value: TaxRatio): bigint {
  let rounded = value.numerator / value.denominator;
  if ((value.numerator % value.denominator) * 2n >= value.denominator) {
    rounded += 1n;
  }
  return rounded;
}

function validateRateBps(candidate: unknown): number {
  if (typeof candidate !== "number" || !Number.isSafeInteger(candidate) || candidate < 0) {
    throw new RangeError("Tax rate must be a non-negative safe integer number of basis points");
  }
  return candidate;
}

function calculateTaxRatios(input: {
  priceAmount: number;
  rates: ReadonlyArray<LineTaxRate>;
  priceBasis: TaxPriceBasis;
}): { amount: bigint; taxes: Array<TaxRatio> } {
  const { priceAmount, rates, priceBasis } = input;

  if (!Number.isSafeInteger(priceAmount) || priceAmount < 0) {
    throw new RangeError("Tax price must be a non-negative safe integer minor-unit amount");
  }
  if (!Array.isArray(rates)) {
    throw new TypeError("Tax rates must be provided as an array");
  }
  if (priceBasis !== "inclusive" && priceBasis !== "exclusive") {
    throw new Error(`Unsupported tax price basis: ${String(priceBasis)}`);
  }

  const normalizedRates: Array<NormalizedLineTaxRate> = [];
  for (const candidate of rates as Array<unknown>) {
    if (typeof candidate !== "object" || candidate === null) {
      throw new TypeError("Each tax rate must include a basis-point rate and compound flag");
    }
    const rate = candidate as { rateBps?: unknown; compound?: unknown };
    const rateBps = validateRateBps(rate.rateBps);
    if (typeof rate.compound !== "boolean") {
      throw new TypeError("Each tax rate must include a boolean compound flag");
    }
    normalizedRates.push({ rateBps: BigInt(rateBps), compound: rate.compound });
  }

  const amount = BigInt(priceAmount);
  const amountRatio = taxRatio(amount);
  const taxes = normalizedRates.map(() => taxRatio(0n));
  if (priceBasis === "exclusive") {
    let compoundBase = amountRatio;
    for (const [index, rate] of normalizedRates.entries()) {
      if (!rate.compound) {
        const tax = calculateRateRatio(amountRatio, rate.rateBps, 10_000n);
        taxes[index] = tax;
        compoundBase = addTaxRatios(compoundBase, tax);
      }
    }
    for (const [index, rate] of normalizedRates.entries()) {
      if (rate.compound) {
        const tax = calculateRateRatio(compoundBase, rate.rateBps, 10_000n);
        taxes[index] = tax;
        compoundBase = addTaxRatios(compoundBase, tax);
      }
    }
  } else {
    const regularRateTotal = normalizedRates.reduce(
      (total, rate) => total + (rate.compound ? 0n : rate.rateBps),
      0n,
    );
    let nonCompoundPrice = amountRatio;
    for (let index = normalizedRates.length - 1; index >= 0; index -= 1) {
      const rate = normalizedRates[index];
      if (rate?.compound) {
        const tax = calculateRateRatio(nonCompoundPrice, rate.rateBps, 10_000n + rate.rateBps);
        taxes[index] = tax;
        nonCompoundPrice = subtractTaxRatios(nonCompoundPrice, tax);
      }
    }
    for (const [index, rate] of normalizedRates.entries()) {
      if (!rate.compound) {
        taxes[index] = calculateRateRatio(
          nonCompoundPrice,
          rate.rateBps,
          10_000n + regularRateTotal,
        );
      }
    }
  }

  return { amount, taxes };
}

function createTaxCalculation(
  amount: bigint,
  taxes: ReadonlyArray<bigint>,
  priceBasis: TaxPriceBasis,
): LineTaxCalculation {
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

/** A line with already selected rates for subtotal-level tax rounding. */
export type SubtotalLineTaxInput = Readonly<{
  priceAmount: number;
  rates: ReadonlyArray<LineTaxRate & { rateId: number | string }>;
  priceBasis: TaxPriceBasis;
}>;

/**
 * Calculate multiple lines with tax rounded after combining the subtotal's selected rates. Any
 * resulting minor-unit remainder is assigned by largest fractional remainder, with line/rate
 * input order as the stable tie-break, so order and refund snapshots reconcile exactly.
 */
export function calculateSubtotalLineTaxes(
  inputs: ReadonlyArray<SubtotalLineTaxInput>,
): Array<LineTaxCalculation> {
  const rows = inputs.map((input, rowIndex) => {
    if (typeof input !== "object" || input === null) {
      throw new TypeError(`Subtotal tax line at index ${rowIndex} is invalid`);
    }
    const normalized = calculateTaxRatios(input);
    if (normalized.taxes.length !== input.rates.length) {
      throw new TypeError(`Subtotal tax line at index ${rowIndex} has mismatched rates`);
    }
    const rateKeys = new Set<string>();
    for (const rate of input.rates) {
      const id = rate.rateId;
      if (
        (typeof id !== "string" || id.trim() === "") &&
        (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1)
      ) {
        throw new TypeError(`Subtotal tax line at index ${rowIndex} has an invalid rate id`);
      }
      const textId = String(id).trim();
      const key = /^\d+$/.test(textId) ? `number:${BigInt(textId)}` : `text:${textId}`;
      if (rateKeys.has(key)) {
        throw new TypeError(`Subtotal tax line at index ${rowIndex} has duplicate rate ids`);
      }
      rateKeys.add(key);
    }
    return {
      amount: normalized.amount,
      taxes: normalized.taxes,
      rates: input.rates,
      priceBasis: input.priceBasis,
      allocated: normalized.taxes.map(() => 0n),
    };
  });

  const entries: Array<{ rowIndex: number; rateIndex: number; ratio: TaxRatio }> = [];
  for (const [rowIndex, row] of rows.entries()) {
    for (const [rateIndex] of row.rates.entries()) {
      const calculationRate = row.taxes[rateIndex];
      if (!calculationRate) {
        throw new TypeError("Subtotal tax rate calculations must match selected rates");
      }
      entries.push({ rowIndex, rateIndex, ratio: calculationRate });
    }
  }

  const totalRatio = entries.reduce(
    (total, entry) => addTaxRatios(total, entry.ratio),
    taxRatio(0n),
  );
  const roundedTotal = roundRatioHalfUp(totalRatio);
  if (roundedTotal > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError("Subtotal tax exceeds the safe integer minor-unit range");
  }
  const ranked = entries.map((entry, index) => {
    const whole = entry.ratio.numerator / entry.ratio.denominator;
    const remainder = taxRatio(
      entry.ratio.numerator % entry.ratio.denominator,
      entry.ratio.denominator,
    );
    rows[entry.rowIndex].allocated[entry.rateIndex] = whole;
    return { ...entry, index, whole, remainder };
  });
  const wholeTotal = ranked.reduce((total, entry) => total + entry.whole, 0n);
  const remaining = roundedTotal - wholeTotal;
  ranked.sort((left, right) => {
    const leftScaled = left.remainder.numerator * right.remainder.denominator;
    const rightScaled = right.remainder.numerator * left.remainder.denominator;
    if (leftScaled !== rightScaled) {
      return leftScaled > rightScaled ? -1 : 1;
    }
    return left.index - right.index;
  });
  for (let index = 0; index < ranked.length && BigInt(index) < remaining; index += 1) {
    const entry = ranked[index];
    if (!entry) {
      throw new RangeError("Subtotal tax allocation exceeded its line capacity");
    }
    rows[entry.rowIndex].allocated[entry.rateIndex] += 1n;
  }

  return rows.map((row) => createTaxCalculation(row.amount, row.allocated, row.priceBasis));
}

/**
 * Calculate ordered regular and compound rates for one line.
 *
 * Rates must already be selected for the line. This helper does not match addresses/classes or
 * select priorities. Intermediate compound bases retain fractional minor units; each returned
 * rate amount is rounded half up once to a currency minor unit.
 */
export function calculateLineTax(input: {
  priceAmount: number;
  rates: ReadonlyArray<LineTaxRate>;
  priceBasis: TaxPriceBasis;
}): LineTaxCalculation {
  const { amount, taxes } = calculateTaxRatios(input);
  return createTaxCalculation(amount, taxes.map(roundRatioHalfUp), input.priceBasis);
}

/**
 * Calculate already-selected non-compound tax rates for one line.
 *
 * This is a convenience form of `calculateLineTax` for callers with no compound rates.
 */
export function calculateRegularLineTax(input: {
  priceAmount: number;
  rateBps: ReadonlyArray<number>;
  priceBasis: TaxPriceBasis;
}): RegularLineTaxCalculation {
  const { priceAmount, rateBps, priceBasis } = input;
  const untrustedRateBps: unknown = rateBps;
  if (!Array.isArray(untrustedRateBps)) {
    throw new TypeError("Tax rates must be provided as an array of basis-point rates");
  }
  const candidates: ReadonlyArray<unknown> = untrustedRateBps;
  const normalizedRateBps: Array<number> = [];
  for (const candidate of candidates) {
    normalizedRateBps.push(validateRateBps(candidate));
  }
  return calculateLineTax({
    priceAmount,
    rates: normalizedRateBps.map((rateBps) => ({ rateBps, compound: false })),
    priceBasis,
  });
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
