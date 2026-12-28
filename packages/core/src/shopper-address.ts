import { z } from "zod";
import type { ShopperAddress } from "./types.ts";

export type { ShopperAddress, ShopperAddressBook, ShopperAddressKind } from "./types.ts";

const optionalAddressText = (max: number) => z.string().trim().max(max).optional();

/** The public account-address fields accepted from shoppers and returned by a host adapter. */
export const shopperAddressSchema: z.ZodType<ShopperAddress> = z.strictObject({
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().min(1).max(100),
  company: optionalAddressText(100),
  address1: z.string().trim().min(1).max(200),
  address2: optionalAddressText(200),
  city: z.string().trim().min(1).max(100),
  region: optionalAddressText(100),
  postcode: optionalAddressText(32),
  country: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{2}$/)
    .transform((country) => country.toUpperCase()),
  phone: optionalAddressText(40),
});

export const shopperAddressKindSchema = z.enum(["billing", "shipping"]);

export const shopperAddressBookSchema = z.strictObject({
  billing: shopperAddressSchema.nullable(),
  shipping: shopperAddressSchema.nullable(),
});

export const MAX_SAVED_SHIPPING_ADDRESSES = 10;

export const savedShippingAddressBookSchema = z
  .strictObject({
    addresses: z
      .array(z.strictObject({ id: z.uuid(), address: shopperAddressSchema }))
      .max(MAX_SAVED_SHIPPING_ADDRESSES),
    defaultId: z.uuid().nullable(),
  })
  .refine(
    ({ addresses, defaultId }) =>
      new Set(addresses.map(({ id }) => id)).size === addresses.length &&
      (defaultId === null || addresses.some(({ id }) => id === defaultId)),
  );
