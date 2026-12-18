import { z } from "zod";
import { isCanonicalTaxClass } from "./tax-class.ts";
import { calculateLineTax } from "./tax.ts";
import type { TaxPriceBasis } from "./tax.ts";
import { matchTaxRates } from "./tax-rates.ts";
import type { TaxDestination, TaxRateCandidate } from "./tax-rates.ts";
import type { ProductTaxStatus } from "./types.ts";

const displayInputSchema = z.strictObject({
  amount: z.int().nonnegative().safe(),
  taxStatus: z.enum(["taxable", "shipping", "none"]),
  taxClass: z.string().refine(isCanonicalTaxClass),
  priceBasis: z.enum(["exclusive", "inclusive"]),
  displayBasis: z.enum(["exclusive", "inclusive"]),
  destination: z.object({
    country: z.string(),
    region: z.string().optional(),
    postcode: z.string().optional(),
    city: z.string().optional(),
  }),
  baseDestination: z
    .object({
      country: z.string(),
      region: z.string().optional(),
      postcode: z.string().optional(),
      city: z.string().optional(),
    })
    .optional(),
  rates: z.array(
    z.strictObject({
      id: z.union([z.string(), z.number()]),
      country: z.string(),
      region: z.string().optional(),
      postcodes: z.array(z.string()).optional(),
      cities: z.array(z.string()).optional(),
      taxClass: z.string().optional(),
      priority: z.int().nonnegative().safe(),
      rateBps: z.int().nonnegative().safe(),
      compound: z.boolean().optional(),
      shipping: z.boolean().optional(),
    }),
  ),
});

/** Convert one trusted catalog amount to its configured display basis without changing the quote. */
export function displayCatalogTaxPrice(input: {
  amount: number;
  taxStatus: ProductTaxStatus;
  taxClass: string;
  priceBasis: TaxPriceBasis;
  displayBasis: TaxPriceBasis;
  baseDestination?: TaxDestination;
  destination: TaxDestination;
  rates: ReadonlyArray<TaxRateCandidate>;
  publishedTaxClasses?: ReadonlySet<string>;
  removedTaxClasses?: ReadonlySet<string>;
}): number {
  const { publishedTaxClasses, removedTaxClasses = new Set<string>(), ...displayInput } = input;
  const parsed = displayInputSchema.safeParse(displayInput);
  if (!parsed.success) {
    throw new TypeError("Catalog tax display input is invalid");
  }
  if (
    parsed.data.taxClass !== "" &&
    !removedTaxClasses.has(parsed.data.taxClass) &&
    (!publishedTaxClasses || !publishedTaxClasses.has(parsed.data.taxClass))
  ) {
    throw new TypeError("Catalog tax display class is not published");
  }
  if (
    parsed.data.taxClass !== "" &&
    publishedTaxClasses?.has(parsed.data.taxClass) &&
    removedTaxClasses.has(parsed.data.taxClass)
  ) {
    throw new TypeError("Catalog tax display classes are inconsistent");
  }
  if (
    (parsed.data.priceBasis === parsed.data.displayBasis &&
      !(parsed.data.priceBasis === "inclusive" && parsed.data.baseDestination)) ||
    parsed.data.taxStatus !== "taxable"
  ) {
    return parsed.data.amount;
  }

  const activeRates = parsed.data.rates.filter(
    (rate) => !removedTaxClasses.has(rate.taxClass ?? ""),
  );

  const destinationRates = matchTaxRates({
    rates: activeRates,
    destination: parsed.data.destination,
    taxClass: parsed.data.taxClass,
  });
  if (parsed.data.priceBasis === "inclusive") {
    const baseRates = matchTaxRates({
      rates: activeRates,
      destination: parsed.data.baseDestination ?? parsed.data.destination,
      taxClass: parsed.data.taxClass,
    });
    const baseCalculation = calculateLineTax({
      priceAmount: parsed.data.amount,
      rates: baseRates,
      priceBasis: "inclusive",
    });
    const destinationCalculation = calculateLineTax({
      priceAmount: baseCalculation.netAmount,
      rates: destinationRates,
      priceBasis: "exclusive",
    });
    return parsed.data.displayBasis === "inclusive"
      ? destinationCalculation.grossAmount
      : destinationCalculation.netAmount;
  }
  const calculation = calculateLineTax({
    priceAmount: parsed.data.amount,
    rates: destinationRates,
    priceBasis: parsed.data.priceBasis,
  });
  return parsed.data.displayBasis === "inclusive" ? calculation.grossAmount : calculation.netAmount;
}
