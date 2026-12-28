import { z } from "zod";
import { shippingContinentCodes } from "./shipping-zone-continents.ts";

const countryCode = z
  .string()
  .trim()
  .regex(/^[A-Za-z]{2}$/)
  .transform((value) => value.toUpperCase());
const regionCode = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .transform((value) => value.toUpperCase());
const continentCode = z
  .string()
  .trim()
  .transform((value) => value.toUpperCase())
  .pipe(z.enum(shippingContinentCodes));

export const shippingZoneLocationSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("country"), countryCode }),
  z.strictObject({ type: z.literal("region"), countryCode, regionCode }),
  z.strictObject({ type: z.literal("continent"), continentCode }),
]);

const postcodeRuleSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((value) => !/[\r\n;,]/.test(value), "Use one postcode rule per array entry.")
  .refine((value) => {
    const rangeParts = value.split("...");
    if (rangeParts.length > 1) {
      return (
        rangeParts.length === 2 &&
        rangeParts.every((part) => part.trim().length > 0 && !part.includes("*"))
      );
    }
    const wildcards = value.split("*").length - 1;
    return wildcards === 0 || (wildcards === 1 && value.endsWith("*"));
  }, "Use an exact postcode, a trailing wildcard, or a range separated by three dots.");

export function shippingCityKey(value: string) {
  return value
    .normalize("NFD")
    .replaceAll(/\p{M}/gu, "")
    .replaceAll(/\s+/gu, " ")
    .trim()
    .toLowerCase();
}

const cityRuleSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .refine(
    (value) => !/[\p{Cc}\p{Cf}<>]/u.test(value) && Boolean(shippingCityKey(value)),
    "Use a city or district name without markup or control characters.",
  );

export const shippingZoneConfigurationSchema = z
  .strictObject({
    order: z.int().nonnegative().safe().default(0),
    locations: z.array(shippingZoneLocationSchema).default([]),
    postcodes: z.array(postcodeRuleSchema).default([]),
    cities: z.array(cityRuleSchema).max(200).optional(),
  })
  .superRefine((zone, context) => {
    if (zone.cities?.length && zone.locations.length === 0) {
      context.addIssue({
        code: "custom",
        path: ["locations"],
        message: "City rules must be limited to at least one country, region, or continent.",
      });
    }
    if (zone.postcodes.length > 0 && zone.locations.length === 0) {
      context.addIssue({
        code: "custom",
        path: ["locations"],
        message: "Postcode rules must be limited to at least one country, region, or continent.",
      });
    }
  });

export type ShippingZoneLocation = z.infer<typeof shippingZoneLocationSchema>;
export type ShippingZoneConfiguration = z.infer<typeof shippingZoneConfigurationSchema>;
