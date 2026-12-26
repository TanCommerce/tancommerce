import { CmsError } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { IndexedDocumentRecord, StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { shippingContinentForCountryCode } from "./shipping-zone-continents.ts";

export const STORE_SELLING_COUNTRIES_ID = "selling-countries";
export const STORE_SELLING_COUNTRIES_KEY = "selling_countries";
export const sellingCountriesSchema = z
  .strictObject({
    mode: z.enum(["all", "include", "exclude"]),
    countries: z
      .array(
        z
          .string()
          .trim()
          .toUpperCase()
          .refine(
            (code) => /^[A-Z]{2}$/.test(code) && Boolean(shippingContinentForCountryCode(code)),
            "Choose a supported country code.",
          ),
      )
      .max(250),
  })
  .refine(
    ({ mode, countries }) =>
      new Set(countries).size === countries.length &&
      (mode === "all" ? countries.length === 0 : countries.length > 0),
    "Choose unique countries for a restricted mode, or none for all countries.",
  );
export type SellingCountries = z.infer<typeof sellingCountriesSchema>;

export function readSellingCountries(
  record: Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null,
) {
  if (!record || record.deletedAt) {
    return { mode: "all" as const, countries: [] };
  }
  try {
    if (record.doc.key !== STORE_SELLING_COUNTRIES_KEY || record.doc.published !== false) {
      throw new Error("Invalid selling countries");
    }
    const value: unknown = JSON.parse(z.string().parse(record.doc.valueJson));
    return sellingCountriesSchema.parse(value);
  } catch {
    throw new CmsError("Store selling countries configuration is invalid.", "CONFLICT");
  }
}

export async function loadSellingCountries(storage?: Pick<StorageOps, "getDocument">) {
  const source = storage ?? (await getStorage());
  return readSellingCountries(
    await source.getDocument("store_settings", STORE_SELLING_COUNTRIES_ID),
  );
}

export function requireSellingCountry(policy: SellingCountries, billingCountry?: string) {
  if (policy.mode === "all") {
    return;
  }
  if (!billingCountry) {
    throw new CmsError("Enter a billing country to review this order.", "CONFLICT", {
      reason: "SELLING_COUNTRY_REQUIRED",
    });
  }
  if (!shippingContinentForCountryCode(billingCountry)) {
    throw new CmsError("Choose a supported billing country.", "CONFLICT", {
      reason: "SELLING_COUNTRY_UNAVAILABLE",
    });
  }
  const listed = policy.countries.includes(billingCountry.toUpperCase());
  if ((policy.mode === "include" && !listed) || (policy.mode === "exclude" && listed)) {
    throw new CmsError("This store does not sell to the selected billing country.", "CONFLICT", {
      reason: "SELLING_COUNTRY_UNAVAILABLE",
    });
  }
}

/** Recheck the confirmed billing country before starting a new payment or offline order. */
export async function requireReservedSellingCountry(
  document: unknown,
  storage: Pick<StorageOps, "getDocument">,
) {
  const country = z
    .object({
      billingCountry: z.preprocess(
        (value) => (value === null || value === "" ? undefined : value),
        z
          .string()
          .regex(/^[A-Z]{2}$/)
          .optional(),
      ),
    })
    .safeParse(document);
  if (!country.success) {
    throw new CmsError("The confirmed billing country is invalid.", "CONFLICT");
  }
  requireSellingCountry(await loadSellingCountries(storage), country.data.billingCountry);
}
