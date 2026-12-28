import { shopperAddressSchema } from "tancommerce/shopper-address";
import { z } from "zod";

export const savedShippingAddresses = z.object({
  addresses: z.array(z.object({ id: z.uuid(), address: shopperAddressSchema })),
  defaultId: z.uuid().nullable(),
});

export type SavedShippingAddresses = z.infer<typeof savedShippingAddresses>;

export function savedAddressLabel({
  firstName,
  lastName,
  address1,
  city,
}: z.infer<typeof shopperAddressSchema>) {
  return `${firstName} ${lastName} · ${address1} · ${city}`;
}
